import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';

import { ConfigService } from '@/core/config/config.service';

import { AuthAuditService } from './auth-audit.service';
import {
  ACCESS_TTL_SECONDS,
  CLOCK_TOLERANCE_SECONDS,
  REFRESH_TTL_SECONDS,
} from '../constants/auth.constants';
import {
  JwtErrorMessage,
  JwtErrorName,
  serviceUnavailable,
  TokenFailureReason,
} from '../errors/auth.errors';

export type TokenUse = 'access' | 'refresh';

export interface TokenPair {
  access: string;
  refresh: string;
}

/** A pair plus what must be stored to make the refresh token single-use. */
export interface IssuedPair extends TokenPair {
  /** `jti` of the refresh token. */
  refreshId: string;
  familyId: string;
  refreshExpiresAt: Date;
}

export interface IssueOptions {
  /** Continues an existing token family (rotation). A new login starts a new one. */
  familyId?: string;
  /** The user's current `tokenVersion`. */
  tokenVersion?: number;
}

/** The verified claims of a token. */
export interface VerifiedToken {
  userId: string;
  jti: string;
  familyId: string;
  tokenVersion: number;
}

interface Claims {
  sub?: unknown;
  iat?: unknown;
  exp?: unknown;
  token_use?: unknown;
  jti?: unknown;
  fid?: unknown;
  tv?: unknown;
}

/** Internal only: the client always receives the generic `invalid_session`. */
export class InvalidTokenError extends Error {
  constructor(readonly reason: TokenFailureReason) {
    super(`Invalid token: ${reason}`);
  }
}

function failureReason(error: unknown): TokenFailureReason {
  const { name, message } = error as { name?: string; message?: string };
  if (name === JwtErrorName.TokenExpired) return TokenFailureReason.Expired;
  if (name === JwtErrorName.NotBefore) return TokenFailureReason.Claims;
  if (
    message === JwtErrorMessage.InvalidSignature ||
    message === JwtErrorMessage.SignatureRequired
  )
    return TokenFailureReason.Signature;
  if (
    message?.startsWith(JwtErrorMessage.IssuerPrefix) ||
    message?.startsWith(JwtErrorMessage.AudiencePrefix)
  )
    return TokenFailureReason.Claims;
  return TokenFailureReason.Malformed;
}

/**
 * HS256 access/refresh tokens with separate keys. The payload carries only
 * `sub`, `iss`, `aud`, `iat`, `exp`, `token_use`, `jti`, `fid` (token family) and
 * `tv` (token version): no roles or email. Stateless: the refresh session
 * is stored by `RefreshSessionService`.
 */
@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly audit: AuthAuditService,
  ) {}

  /** Both tokens are built before anything is sent; a failure leaves no partial state (503). */
  async issuePair(
    userId: string,
    options: IssueOptions = {},
  ): Promise<IssuedPair> {
    const familyId = options.familyId ?? randomUUID();
    const tokenVersion = options.tokenVersion ?? 0;
    const refreshId = randomUUID();
    try {
      const [access, refresh] = await Promise.all([
        this.sign(userId, 'access', randomUUID(), familyId, tokenVersion),
        this.sign(userId, 'refresh', refreshId, familyId, tokenVersion),
      ]);
      return {
        access,
        refresh,
        refreshId,
        familyId,
        refreshExpiresAt: new Date(Date.now() + REFRESH_TTL_SECONDS * 1000),
      };
    } catch {
      this.audit.error('token.signing_unavailable', { userId });
      throw serviceUnavailable('Could not create a session');
    }
  }

  verifyAccess(token: string | undefined): Promise<VerifiedToken> {
    return this.verify(token, 'access');
  }

  verifyRefresh(token: string | undefined): Promise<VerifiedToken> {
    return this.verify(token, 'refresh');
  }

  /**
   * Logout only: the signature is still checked, but an expired token is
   * accepted so its family can be revoked after the access token lapsed.
   */
  verifyForLogout(
    token: string | undefined,
    use: TokenUse,
  ): Promise<VerifiedToken> {
    return this.verify(token, use, true);
  }

  private sign(
    userId: string,
    use: TokenUse,
    jti: string,
    familyId: string,
    tokenVersion: number,
  ): Promise<string> {
    return this.jwt.signAsync(
      { token_use: use, jti, fid: familyId, tv: tokenVersion },
      {
        algorithm: 'HS256',
        secret: this.secret(use),
        subject: userId,
        issuer: this.config.get('JWT_ISSUER'),
        audience: this.config.get('JWT_AUDIENCE'),
        expiresIn: use === 'access' ? ACCESS_TTL_SECONDS : REFRESH_TTL_SECONDS,
      },
    );
  }

  /** Resolves with the claims of a valid token of the expected kind. */
  private async verify(
    token: string | undefined,
    use: TokenUse,
    ignoreExpiration = false,
  ): Promise<VerifiedToken> {
    if (!token) throw new InvalidTokenError(TokenFailureReason.Missing);

    let claims: Claims;
    try {
      claims = await this.jwt.verifyAsync<Claims>(token, {
        algorithms: ['HS256'],
        secret: this.secret(use),
        issuer: this.config.get('JWT_ISSUER'),
        audience: this.config.get('JWT_AUDIENCE'),
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        ignoreExpiration,
      });
    } catch (error) {
      throw new InvalidTokenError(failureReason(error));
    }

    if (claims.token_use !== use)
      throw new InvalidTokenError(TokenFailureReason.TokenUse);
    if (
      typeof claims.sub !== 'string' ||
      !isUUID(claims.sub) ||
      typeof claims.iat !== 'number' ||
      typeof claims.exp !== 'number' ||
      typeof claims.jti !== 'string' ||
      !isUUID(claims.jti) ||
      typeof claims.fid !== 'string' ||
      !isUUID(claims.fid) ||
      typeof claims.tv !== 'number' ||
      !Number.isInteger(claims.tv) ||
      claims.tv < 0
    ) {
      throw new InvalidTokenError(TokenFailureReason.Claims);
    }
    return {
      userId: claims.sub,
      jti: claims.jti,
      familyId: claims.fid,
      tokenVersion: claims.tv,
    };
  }

  private secret(use: TokenUse): string {
    return this.config.get(
      use === 'access' ? 'JWT_ACCESS_SECRET' : 'JWT_REFRESH_SECRET',
    );
  }
}
