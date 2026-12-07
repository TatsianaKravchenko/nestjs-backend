import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { UserStatus } from '@/modules/users/entities/user.entity';
import { UsersService } from '@/modules/users/users.service';

import { AuthAuditService } from './auth-audit.service';
import { RefreshSessionService } from './refresh-session.service';
import { SessionService } from './session.service';
import { InvalidTokenError, TokenService } from './token.service';

const USER_ID = '0b8b6f4e-6a53-4b0c-9a51-0d3d7a4c9f10';
const FAMILY_ID = '2d9a6a52-9d0e-4b0b-a7c3-5e1f4c8b7a22';
const CLAIMS = {
  userId: USER_ID,
  jti: '7f1c1d0e-3a52-4c55-8f34-1b6a2f0e9d11',
  familyId: FAMILY_ID,
  tokenVersion: 0,
};
const ctx = { ip: '1.1.1.1', requestId: 'req-1' };

function build() {
  const tokens = {
    verifyAccess: jest.fn().mockResolvedValue(CLAIMS),
    verifyRefresh: jest.fn().mockResolvedValue(CLAIMS),
    verifyForLogout: jest.fn().mockResolvedValue(CLAIMS),
  };
  const users = {
    findAuthState: jest.fn().mockResolvedValue({
      id: USER_ID,
      status: UserStatus.ACTIVE,
      tokenVersion: 0,
    }),
    incrementTokenVersion: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const sessions = {
    rotate: jest.fn().mockResolvedValue({
      kind: 'rotated',
      tokens: { access: 'a', refresh: 'r' },
    }),
    revokeFamily: jest.fn().mockResolvedValue(undefined),
    revokeAllForUser: jest.fn().mockResolvedValue(undefined),
  };
  const service = new SessionService(
    tokens as unknown as TokenService,
    users as unknown as UsersService,
    audit as unknown as AuthAuditService,
    sessions as unknown as RefreshSessionService,
  );
  return { service, tokens, users, audit, sessions };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (e: unknown) => e,
  );
}

describe('SessionService.authenticate', () => {
  it('resolves with the user id of an active user', async () => {
    const { service, users } = build();

    await expect(service.authenticate('token')).resolves.toBe(USER_ID);
    expect(users.findAuthState).toHaveBeenCalledWith(USER_ID);
  });

  it.each([
    'missing',
    'malformed',
    'signature',
    'expired',
    'claims',
    'token_use',
  ] as const)(
    'answers invalid_session for a %s token and logs the category',
    async (reason) => {
      const { service, tokens, users, audit } = build();
      tokens.verifyAccess.mockRejectedValue(new InvalidTokenError(reason));

      const error = await failure(service.authenticate('token', ctx));

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).getResponse()).toEqual({
        statusCode: 401,
        code: 'invalid_session',
        message: 'Invalid session',
      });
      expect(users.findAuthState).not.toHaveBeenCalled();
      expect(audit.warn).toHaveBeenCalledWith('access.rejected', {
        category: reason,
        status: 401,
        reason,
        userId: undefined,
        requestId: 'req-1',
      });
    },
  );

  it.each([
    ['unknown user', null],
    [
      'pending user',
      { id: USER_ID, status: UserStatus.PENDING, tokenVersion: 0 },
    ],
    ['blocked user', { id: USER_ID, status: 'blocked', tokenVersion: 0 }],
    ['deleting user', { id: USER_ID, status: 'deleting', tokenVersion: 0 }],
    ['deleted user', { id: USER_ID, status: 'deleted', tokenVersion: 0 }],
  ])('answers the same invalid_session for a %s', async (_name, user) => {
    const { service, users, audit } = build();
    users.findAuthState.mockResolvedValue(user);

    const error = await failure(service.authenticate('token', ctx));

    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'invalid_session',
    });
    expect(audit.warn).toHaveBeenCalledWith(
      'access.rejected',
      expect.objectContaining({ reason: 'user_inactive' }),
    );
  });

  it.each([
    ['older', 0, 1],
    ['newer', 2, 1],
  ])(
    'rejects a token whose version is %s than the stored one',
    async (_name, tokenVersion, stored) => {
      const { service, tokens, users, audit } = build();
      tokens.verifyAccess.mockResolvedValue({ ...CLAIMS, tokenVersion });
      users.findAuthState.mockResolvedValue({
        id: USER_ID,
        status: UserStatus.ACTIVE,
        tokenVersion: stored,
      });

      const error = await failure(service.authenticate('token', ctx));

      expect((error as UnauthorizedException).getResponse()).toMatchObject({
        code: 'invalid_session',
      });
      expect(audit.warn).toHaveBeenCalledWith(
        'access.rejected',
        expect.objectContaining({ reason: 'token_version', userId: USER_ID }),
      );
    },
  );

  it('rethrows an unexpected verification error instead of answering 401', async () => {
    const { service, tokens, users } = build();
    const unexpected = new Error('boom');
    tokens.verifyAccess.mockRejectedValue(unexpected);

    await expect(service.authenticate('token', ctx)).rejects.toBe(unexpected);
    expect(users.findAuthState).not.toHaveBeenCalled();
  });

  it('answers 503, not 401, when the database is unavailable', async () => {
    const { service, users } = build();
    users.findAuthState.mockRejectedValue(new Error('connection refused'));

    await expect(service.authenticate('token')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe('SessionService.refresh', () => {
  it('rotates the presented token and returns the new pair', async () => {
    const { service, tokens, sessions, audit } = build();

    await expect(service.refresh('refresh-token', ctx)).resolves.toEqual({
      access: 'a',
      refresh: 'r',
    });
    expect(tokens.verifyRefresh).toHaveBeenCalledWith('refresh-token');
    expect(sessions.rotate).toHaveBeenCalledWith(CLAIMS);
    expect(audit.info).toHaveBeenCalledWith('refresh.success', {
      userId: USER_ID,
      familyId: FAMILY_ID,
      requestId: 'req-1',
    });
  });

  it('answers invalid_session and rotates nothing without a valid token', async () => {
    const { service, tokens, sessions, audit } = build();
    tokens.verifyRefresh.mockRejectedValue(new InvalidTokenError('missing'));

    const error = await failure(service.refresh(undefined, ctx));

    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'invalid_session',
    });
    expect(sessions.rotate).not.toHaveBeenCalled();
    expect(audit.warn).toHaveBeenCalledWith(
      'refresh.failed',
      expect.objectContaining({ reason: 'missing' }),
    );
  });

  it('refuses a user who is no longer active', async () => {
    const { service, users, sessions } = build();
    users.findAuthState.mockResolvedValue({
      id: USER_ID,
      status: UserStatus.PENDING,
      tokenVersion: 0,
    });

    await expect(service.refresh('refresh-token', ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(sessions.rotate).not.toHaveBeenCalled();
  });

  it('refuses a refresh token from before the user logged out everywhere', async () => {
    const { service, users, sessions } = build();
    users.findAuthState.mockResolvedValue({
      id: USER_ID,
      status: UserStatus.ACTIVE,
      tokenVersion: 1,
    });

    await expect(service.refresh('refresh-token', ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(sessions.rotate).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown', 'unknown_session'],
    ['expired', 'session_expired'],
  ])('answers invalid_session for a %s session', async (kind, reason) => {
    const { service, sessions, audit } = build();
    sessions.rotate.mockResolvedValue({ kind });

    const error = await failure(service.refresh('refresh-token', ctx));

    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'invalid_session',
    });
    expect(audit.warn).toHaveBeenCalledWith(
      'refresh.failed',
      expect.objectContaining({ reason }),
    );
    expect(audit.warn).not.toHaveBeenCalledWith(
      'refresh.reuse_detected',
      expect.anything(),
    );
  });

  it('answers invalid_session and logs a breach when a used token is replayed', async () => {
    const { service, sessions, audit } = build();
    sessions.rotate.mockResolvedValue({ kind: 'reuse', familyId: FAMILY_ID });

    const error = await failure(service.refresh('refresh-token', ctx));

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toMatchObject({
      code: 'invalid_session',
    });
    expect(audit.warn).toHaveBeenCalledWith('refresh.reuse_detected', {
      userId: USER_ID,
      familyId: FAMILY_ID,
      requestId: 'req-1',
    });
  });

  it('answers 503 when the user lookup fails', async () => {
    const { service, users } = build();
    users.findAuthState.mockRejectedValue(new Error('down'));

    await expect(service.refresh('refresh-token', ctx)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('answers 503 when the session store fails', async () => {
    const { service, sessions } = build();
    sessions.rotate.mockRejectedValue(new Error('down'));

    await expect(service.refresh('refresh-token', ctx)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('keeps an HTTP error from signing (503) as it is', async () => {
    const { service, sessions } = build();
    const signing = new ServiceUnavailableException('signing');
    sessions.rotate.mockRejectedValue(signing);

    await expect(service.refresh('refresh-token', ctx)).rejects.toBe(signing);
  });
});

describe('SessionService.logout', () => {
  it('revokes the family of each presented token once', async () => {
    const { service, tokens, sessions } = build();

    await service.logout({ access: 'a', refresh: 'r' }, ctx);

    expect(tokens.verifyForLogout).toHaveBeenCalledWith('a', 'access');
    expect(tokens.verifyForLogout).toHaveBeenCalledWith('r', 'refresh');
    expect(sessions.revokeFamily).toHaveBeenCalledTimes(1);
    expect(sessions.revokeFamily).toHaveBeenCalledWith(FAMILY_ID);
  });

  it('revokes with only an access token (the refresh cookie is path-scoped)', async () => {
    const { service, tokens, sessions } = build();
    tokens.verifyForLogout.mockImplementation((token?: string) =>
      token
        ? Promise.resolve(CLAIMS)
        : Promise.reject(new InvalidTokenError('missing')),
    );

    await service.logout({ access: 'a' }, ctx);

    expect(sessions.revokeFamily).toHaveBeenCalledWith(FAMILY_ID);
  });

  it('ignores invalid tokens and revokes nothing', async () => {
    const { service, tokens, sessions } = build();
    tokens.verifyForLogout.mockRejectedValue(
      new InvalidTokenError('malformed'),
    );

    await expect(
      service.logout({ access: 'bad', refresh: 'bad' }, ctx),
    ).resolves.toBeUndefined();
    expect(sessions.revokeFamily).not.toHaveBeenCalled();
  });

  it('answers 503 when the session store fails', async () => {
    const { service, sessions } = build();
    sessions.revokeFamily.mockRejectedValue(new Error('down'));

    await expect(
      service.logout({ access: 'a', refresh: 'r' }, ctx),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('SessionService.logoutAll', () => {
  it('bumps the token version and revokes every session of the user', async () => {
    const { service, users, sessions } = build();

    await service.logoutAll(USER_ID);

    expect(users.incrementTokenVersion).toHaveBeenCalledWith(USER_ID);
    expect(sessions.revokeAllForUser).toHaveBeenCalledWith(USER_ID);
  });
});
