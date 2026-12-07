/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { ServiceUnavailableException } from '@nestjs/common';
import { IsNull } from 'typeorm';

import { RefreshSession } from '../entities/refresh-session.entity';
import { RefreshSessionService } from './refresh-session.service';
import { TokenService } from './token.service';

const USER_ID = '0b8b6f4e-6a53-4b0c-9a51-0d3d7a4c9f10';
const FAMILY_ID = '2d9a6a52-9d0e-4b0b-a7c3-5e1f4c8b7a22';
const PRESENTED = {
  userId: USER_ID,
  jti: '7f1c1d0e-3a52-4c55-8f34-1b6a2f0e9d11',
  familyId: FAMILY_ID,
  tokenVersion: 3,
};
const EXPIRES = new Date('2030-01-01T00:00:00Z');

function build() {
  const manager = {
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    insert: jest.fn().mockResolvedValue(undefined),
  };
  const repo = {
    manager,
    findOne: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const tokens = {
    issuePair: jest.fn().mockResolvedValue({
      access: 'acc',
      refresh: 'ref',
      refreshId: 'new-jti',
      familyId: FAMILY_ID,
      refreshExpiresAt: EXPIRES,
    }),
  };
  const dataSource = {
    transaction: jest.fn((work: (m: unknown) => Promise<unknown>) =>
      work(manager),
    ),
  };
  const service = new RefreshSessionService(
    repo as never,
    tokens as unknown as TokenService,
    dataSource as never,
  );
  return { service, repo, manager, tokens, dataSource };
}

describe('RefreshSessionService.start', () => {
  it('signs a pair in a new family and stores its refresh session', async () => {
    const { service, manager, tokens } = build();
    tokens.issuePair.mockResolvedValue({
      access: 'acc',
      refresh: 'ref',
      refreshId: 'jti-1',
      familyId: 'fam-1',
      refreshExpiresAt: EXPIRES,
    });

    await expect(service.start(USER_ID, 2)).resolves.toEqual({
      access: 'acc',
      refresh: 'ref',
    });

    expect(tokens.issuePair).toHaveBeenCalledWith(USER_ID, { tokenVersion: 2 });
    expect(manager.insert).toHaveBeenCalledWith(RefreshSession, {
      id: 'jti-1',
      userId: USER_ID,
      familyId: 'fam-1',
      expiresAt: EXPIRES,
    });
  });

  it('uses the given transaction manager', async () => {
    const { service, manager } = build();
    const other = { insert: jest.fn().mockResolvedValue(undefined) };

    await service.start(USER_ID, 0, other as never);

    expect(other.insert).toHaveBeenCalledTimes(1);
    expect(manager.insert).not.toHaveBeenCalled();
  });

  it('stores nothing when signing fails', async () => {
    const { service, manager, tokens } = build();
    tokens.issuePair.mockRejectedValue(new ServiceUnavailableException());

    await expect(service.start(USER_ID, 0)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(manager.insert).not.toHaveBeenCalled();
  });
});

describe('RefreshSessionService.rotate', () => {
  it('claims the token, then issues and stores the next one in the same family', async () => {
    const { service, manager, tokens, dataSource } = build();

    await expect(service.rotate(PRESENTED)).resolves.toEqual({
      kind: 'rotated',
      tokens: { access: 'acc', refresh: 'ref' },
    });

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(manager.update).toHaveBeenCalledWith(
      RefreshSession,
      expect.objectContaining({
        id: PRESENTED.jti,
        userId: USER_ID,
        familyId: FAMILY_ID,
        revokedAt: IsNull(),
      }),
      { revokedAt: expect.any(Date) },
    );
    expect(tokens.issuePair).toHaveBeenCalledWith(USER_ID, {
      familyId: FAMILY_ID,
      tokenVersion: 3,
    });
    expect(manager.insert).toHaveBeenCalledWith(RefreshSession, {
      id: 'new-jti',
      userId: USER_ID,
      familyId: FAMILY_ID,
      expiresAt: EXPIRES,
    });
  });

  it('revokes the whole family when the token was already used', async () => {
    const { service, manager, repo, tokens } = build();
    manager.update.mockResolvedValue({ affected: 0 });
    repo.findOne.mockResolvedValue({
      id: PRESENTED.jti,
      revokedAt: new Date(),
    });

    await expect(service.rotate(PRESENTED)).resolves.toEqual({
      kind: 'reuse',
      familyId: FAMILY_ID,
    });

    expect(tokens.issuePair).not.toHaveBeenCalled();
    expect(manager.insert).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith(
      { familyId: FAMILY_ID, revokedAt: IsNull() },
      { revokedAt: expect.any(Date) },
    );
  });

  it('answers unknown, without revoking, for a token that was never stored', async () => {
    const { service, manager, repo } = build();
    manager.update.mockResolvedValue({ affected: 0 });

    await expect(service.rotate(PRESENTED)).resolves.toEqual({
      kind: 'unknown',
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('answers expired, without revoking, for an unused but expired session', async () => {
    const { service, manager, repo } = build();
    manager.update.mockResolvedValue({ affected: 0 });
    repo.findOne.mockResolvedValue({ id: PRESENTED.jti, revokedAt: null });

    await expect(service.rotate(PRESENTED)).resolves.toEqual({
      kind: 'expired',
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('rolls back (the error leaves the transaction) when signing fails', async () => {
    const { service, manager, tokens } = build();
    tokens.issuePair.mockRejectedValue(new ServiceUnavailableException());

    await expect(service.rotate(PRESENTED)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(manager.insert).not.toHaveBeenCalled();
  });
});

describe('RefreshSessionService revocation', () => {
  it('revokes only the active sessions of a family', async () => {
    const { service, repo } = build();

    await service.revokeFamily(FAMILY_ID);

    expect(repo.update).toHaveBeenCalledWith(
      { familyId: FAMILY_ID, revokedAt: IsNull() },
      { revokedAt: expect.any(Date) },
    );
  });

  it('revokes only the active sessions of a user', async () => {
    const { service, repo } = build();

    await service.revokeAllForUser(USER_ID);

    expect(repo.update).toHaveBeenCalledWith(
      { userId: USER_ID, revokedAt: IsNull() },
      { revokedAt: expect.any(Date) },
    );
  });
});
