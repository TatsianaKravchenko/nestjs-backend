import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  IsNull,
  MoreThan,
  Repository,
} from 'typeorm';

import { RefreshSession } from '../entities/refresh-session.entity';
import { TokenPair, TokenService, VerifiedToken } from './token.service';

export type RotateOutcome =
  | { kind: 'rotated'; tokens: TokenPair }
  | { kind: 'unknown' }
  | { kind: 'expired' }
  /** A used refresh token was presented again: the whole family is now revoked. */
  | { kind: 'reuse'; familyId: string };

/**
 * Server-side state of refresh tokens. Every refresh token is single-use: it
 * is stored on issue and marked revoked when rotated.
 */
@Injectable()
export class RefreshSessionService {
  constructor(
    @InjectRepository(RefreshSession)
    private readonly sessions: Repository<RefreshSession>,
    private readonly tokens: TokenService,
    private readonly dataSource: DataSource,
  ) {}

  /** A new login: signs a pair in a new family and stores its refresh session. */
  async start(
    userId: string,
    tokenVersion: number,
    manager: EntityManager = this.sessions.manager,
  ): Promise<TokenPair> {
    const issued = await this.tokens.issuePair(userId, { tokenVersion });
    await manager.insert(RefreshSession, {
      id: issued.refreshId,
      userId,
      familyId: issued.familyId,
      expiresAt: issued.refreshExpiresAt,
    });
    return { access: issued.access, refresh: issued.refresh };
  }

  /**
   * Uses up the presented refresh token and issues the next pair in its
   * family. The claim is one conditional UPDATE, so two concurrent requests
   * with the same token cannot both succeed. Signing and storing happen in the
   * same transaction: a failure leaves the presented token usable.
   */
  async rotate(presented: VerifiedToken): Promise<RotateOutcome> {
    const tokens = await this.dataSource.transaction(async (manager) => {
      const claimed = await manager.update(
        RefreshSession,
        {
          id: presented.jti,
          userId: presented.userId,
          familyId: presented.familyId,
          revokedAt: IsNull(),
          expiresAt: MoreThan(new Date()),
        },
        { revokedAt: new Date() },
      );
      if (!claimed.affected) return null;

      const issued = await this.tokens.issuePair(presented.userId, {
        familyId: presented.familyId,
        tokenVersion: presented.tokenVersion,
      });
      await manager.insert(RefreshSession, {
        id: issued.refreshId,
        userId: presented.userId,
        familyId: presented.familyId,
        expiresAt: issued.refreshExpiresAt,
      });
      return { access: issued.access, refresh: issued.refresh };
    });
    if (tokens) return { kind: 'rotated', tokens };

    const row = await this.sessions.findOne({
      where: {
        id: presented.jti,
        userId: presented.userId,
        familyId: presented.familyId,
      },
    });
    if (!row) return { kind: 'unknown' };
    if (row.revokedAt) {
      await this.revokeFamily(presented.familyId);
      return { kind: 'reuse', familyId: presented.familyId };
    }
    return { kind: 'expired' };
  }

  /** Revokes every still-active session of one token family. */
  async revokeFamily(familyId: string): Promise<void> {
    await this.sessions.update(
      { familyId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  /** Revokes every still-active session of a user. */
  async revokeAllForUser(userId: string): Promise<void> {
    await this.sessions.update(
      { userId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }
}
