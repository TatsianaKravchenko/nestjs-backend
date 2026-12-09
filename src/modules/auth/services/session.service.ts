import { HttpException, Injectable } from '@nestjs/common';

import { User, UserStatus } from '@/modules/users/entities/user.entity';
import { UsersService } from '@/modules/users/users.service';

import { AuthAuditService, RequestContext } from './auth-audit.service';
import {
  authorizationUnavailable,
  invalidSession,
  serviceUnavailable,
  TokenFailureReason,
} from '../errors/auth.errors';
import {
  RefreshSessionService,
  RotateOutcome,
} from './refresh-session.service';
import {
  InvalidTokenError,
  TokenPair,
  TokenService,
  VerifiedToken,
} from './token.service';

/**
 * Turns a token into a trusted user id. Every check re-reads the user, so a
 * user who is no longer `active`, or whose `tokenVersion` moved on, loses
 * access and refresh immediately. Refresh tokens are single-use and tracked
 * server-side (see `RefreshSessionService`).
 */
@Injectable()
export class SessionService {
  constructor(
    private readonly tokens: TokenService,
    private readonly users: UsersService,
    private readonly audit: AuthAuditService,
    private readonly sessions: RefreshSessionService,
  ) {}

  /** The shared access-token check. Resolves with the verified `userId`. */
  async authenticate(
    accessToken: string | undefined,
    ctx?: Partial<RequestContext>,
  ): Promise<string> {
    const claims = await this.verifiedActiveUser(
      this.tokens.verifyAccess(accessToken),
      'access.rejected',
      ctx,
    );
    return claims.userId;
  }

  /**
   * Rotates both tokens. The presented refresh token is used up; presenting
   * a used one again revokes its whole family and answers 401.
   */
  async refresh(
    refreshToken: string | undefined,
    ctx: RequestContext,
  ): Promise<TokenPair> {
    const claims = await this.verifiedActiveUser(
      this.tokens.verifyRefresh(refreshToken),
      'refresh.failed',
      ctx,
    );

    let outcome: RotateOutcome;
    try {
      outcome = await this.sessions.rotate(claims);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.audit.error('auth.database_unavailable', {
        category: 'refresh_sessions',
        status: 503,
        requestId: ctx.requestId,
      });
      throw serviceUnavailable();
    }

    if (outcome.kind === 'rotated') {
      this.audit.info('refresh.success', {
        userId: claims.userId,
        familyId: claims.familyId,
        requestId: ctx.requestId,
      });
      return outcome.tokens;
    }
    if (outcome.kind === 'reuse') {
      this.audit.warn('refresh.reuse_detected', {
        userId: claims.userId,
        familyId: claims.familyId,
        requestId: ctx.requestId,
      });
    }
    return this.reject(
      'refresh.failed',
      outcome.kind === 'reuse'
        ? TokenFailureReason.ReuseDetected
        : outcome.kind === 'expired'
          ? TokenFailureReason.SessionExpired
          : TokenFailureReason.UnknownSession,
      ctx,
      claims.userId,
    );
  }

  /**
   * Revokes the token family of each presented token. Invalid or unsigned
   * tokens are ignored (logout stays idempotent); an expired one still names
   * its family. The refresh cookie is only sent to `/api/auth/refresh`, so the
   * access token is what normally identifies the family here.
   */
  async logout(
    tokens: { access?: string; refresh?: string },
    ctx: RequestContext,
  ): Promise<void> {
    const families = new Set<string>();
    const userIds = new Set<string>();
    for (const [use, token] of [
      ['access', tokens.access],
      ['refresh', tokens.refresh],
    ] as const) {
      try {
        const claims = await this.tokens.verifyForLogout(token, use);
        families.add(claims.familyId);
        userIds.add(claims.userId);
      } catch (error) {
        if (!(error instanceof InvalidTokenError)) throw error;
      }
    }

    try {
      for (const familyId of families) {
        await this.sessions.revokeFamily(familyId);
      }
    } catch {
      this.audit.error('auth.database_unavailable', {
        category: 'refresh_sessions',
        status: 503,
        requestId: ctx.requestId,
      });
      throw serviceUnavailable();
    }
    for (const userId of userIds) {
      this.audit.info('logout.success', { userId, requestId: ctx.requestId });
    }
  }

  /** "Log out from all devices": every token issued so far stops working. */
  async logoutAll(userId: string): Promise<void> {
    await this.users.incrementTokenVersion(userId);
    await this.sessions.revokeAllForUser(userId);
    this.audit.info('logout.all', { userId });
  }

  private async verifiedActiveUser(
    verification: Promise<VerifiedToken>,
    failureEvent: string,
    ctx?: Partial<RequestContext>,
  ): Promise<VerifiedToken> {
    let claims: VerifiedToken;
    try {
      claims = await verification;
    } catch (error) {
      if (!(error instanceof InvalidTokenError)) throw error;
      this.reject(failureEvent, error.reason, ctx);
    }

    let user: Pick<User, 'id' | 'status' | 'tokenVersion'> | null;
    try {
      user = await this.users.findAuthState(claims.userId);
    } catch {
      this.audit.error('auth.database_unavailable', {
        category: 'users',
        status: 503,
        requestId: ctx?.requestId,
      });
      throw failureEvent === 'access.rejected'
        ? authorizationUnavailable()
        : serviceUnavailable();
    }

    if (!user || user.status !== UserStatus.ACTIVE) {
      this.reject(
        failureEvent,
        TokenFailureReason.UserInactive,
        ctx,
        claims.userId,
      );
    }
    if (user.tokenVersion !== claims.tokenVersion) {
      this.reject(
        failureEvent,
        TokenFailureReason.TokenVersion,
        ctx,
        claims.userId,
      );
    }
    return claims;
  }

  private reject(
    event: string,
    reason: TokenFailureReason,
    ctx?: Partial<RequestContext>,
    userId?: string,
  ): never {
    this.audit.warn(event, {
      category: reason,
      reason,
      status: 401,
      userId,
      requestId: ctx?.requestId,
    });
    throw invalidSession();
  }
}
