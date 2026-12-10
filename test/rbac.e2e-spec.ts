/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
import { ValidationPipe } from '@nestjs/common';
import { applyGlobalPrefix } from '@/core/http/http-setup';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import {
  initializeTransactionalContext,
  StorageDriver,
} from 'typeorm-transactional';

import { AppModule } from '../src/core/app/app.module';
import { ConfigService } from '../src/core/config/config.service';
import { MailService } from '../src/modules/auth/services/mail.service';
import { TokenService } from '../src/modules/auth/services/token.service';
import { ensurePermission, insertGrant } from './support/rbac-sql';

// Must not start with "e2e-": auth-registration.e2e-spec.ts deletes 'e2e-%' users in parallel.
const PREFIX = 'rbac-spec';
const DOMAIN = '@example.test';
let counter = 0;
const unique = (label: string) =>
  `${PREFIX}-${label}-${Date.now()}-${counter++}`;

type TestApp = NestFastifyApplication & { db: DataSource };

let transactionalReady = false;

/** Requests authenticate with a real access token cookie, like a signed-in browser. */
async function createApp(): Promise<TestApp> {
  if (!transactionalReady) {
    initializeTransactionalContext({ storageDriver: StorageDriver.AUTO });
    transactionalReady = true;
  }

  const env: Record<string, string> = {
    REGISTRATION_CONFIRMATION_ENABLED: 'false',
    REGISTRATION_THROTTLE_LIMIT: '1000',
    REGISTRATION_THROTTLE_TTL: '60000',
  };
  const config = { get: (key: string) => env[key] ?? process.env[key] };
  const mail = {
    sendRegistrationOtp: () => Promise.resolve(),
    sendRegistrationMagicLink: () => Promise.resolve(),
  };

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ConfigService)
    .useValue(config)
    .overrideProvider(MailService)
    .useValue(mail)
    .compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
  ) as TestApp;
  applyGlobalPrefix(app);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  app.db = app.get(DataSource);
  return app;
}

describe('RBAC admin API (e2e)', () => {
  let app: TestApp;
  let adminId: string;
  let plainUserId: string;
  let adminRoleId: string;

  const call = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    options: { user?: string; payload?: object } = {},
  ) => {
    const headers: Record<string, string> = {};
    if (options.user) {
      const { access } = await app
        .get(TokenService, { strict: false })
        .issuePair(options.user);
      headers.cookie = `access_token=${access}`;
    }
    return app.inject({ method, url, payload: options.payload, headers });
  };

  const asAdmin = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ) => call(method, url, { user: adminId, payload });

  async function createUser(label: string): Promise<string> {
    const rows: { id: string }[] = await app.db.query(
      `INSERT INTO users (email, password_hash, status)
       VALUES ($1, 'x', 'active') RETURNING id`,
      [`${unique(label)}${DOMAIN}`],
    );
    return rows[0].id;
  }

  async function bumpVersion() {
    await app.db.query(
      'UPDATE rbac_policy_state SET version = version + 1 WHERE id = 1',
    );
  }

  beforeAll(async () => {
    app = await createApp();

    // An admin that holds rbac@manage through its own role, independent of bootstrap.
    await ensurePermission(app.db, 'rbac', ['manage']);
    const roles: { id: string }[] = await app.db.query(
      `INSERT INTO roles (name) VALUES ($1) RETURNING id`,
      [unique('admin')],
    );
    adminRoleId = roles[0].id;
    await insertGrant(app.db, adminRoleId, 'rbac', 'all');
    adminId = await createUser('admin');
    plainUserId = await createUser('plain');
    await app.db.query(
      `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)`,
      [adminId, adminRoleId],
    );
    await bumpVersion();
  });

  afterAll(async () => {
    await app.db.query(
      `DELETE FROM user_roles WHERE user_id IN
         (SELECT id FROM users WHERE email LIKE '${PREFIX}-%${DOMAIN}')`,
    );
    await app.db.query(
      `DELETE FROM grants WHERE role_id IN
         (SELECT id FROM roles WHERE name LIKE '${PREFIX}-%')
         OR permission_id IN (SELECT id FROM permissions WHERE name LIKE '${PREFIX}-%')`,
    );
    await app.db.query(`DELETE FROM roles WHERE name LIKE '${PREFIX}-%'`);
    await app.db.query(`DELETE FROM permissions WHERE name LIKE '${PREFIX}-%'`);
    await app.db.query(
      `DELETE FROM users WHERE email LIKE '${PREFIX}-%${DOMAIN}'`,
    );
    await bumpVersion();
    await app.close();
  });

  describe('access control', () => {
    it('answers 401 without an authenticated user', async () => {
      const res = await call('GET', '/api/admin/rbac/roles');

      expect(res.statusCode).toBe(401);
    });

    it('answers 403 to a user without rbac@manage, on every route family', async () => {
      const id = '00000000-0000-4000-8000-000000000000';
      const checks: [Parameters<typeof call>[0], string][] = [
        ['GET', '/api/admin/rbac/roles'],
        ['POST', '/api/admin/rbac/roles'],
        ['GET', '/api/admin/rbac/permissions'],
        ['GET', '/api/admin/rbac/grants'],
        ['GET', `/api/admin/rbac/users/${plainUserId}/roles`],
        ['PUT', `/api/admin/rbac/users/${plainUserId}/roles`],
        // Existence is not revealed: 403, not 404.
        ['GET', `/api/admin/rbac/roles/${id}`],
        ['DELETE', `/api/admin/rbac/roles/${id}`],
      ];

      for (const [method, url] of checks) {
        const res = await call(method, url, {
          user: plainUserId,
          payload: method === 'GET' || method === 'DELETE' ? undefined : {},
        });
        expect([method, url, res.statusCode]).toEqual([method, url, 403]);
      }
    });

    it('does not reveal roles in the 403 body', async () => {
      const res = await call('GET', '/api/admin/rbac/roles', {
        user: plainUserId,
      });

      expect(res.body).not.toMatch(/admin|role/i);
    });

    it('answers 403 permission_denied for an active user without the permission', async () => {
      const res = await call('GET', '/api/admin/rbac/roles', {
        user: plainUserId,
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'permission_denied' });
    });

    it('rejects a cross-origin write without the CSRF header, before RBAC', async () => {
      const { access } = await app
        .get(TokenService, { strict: false })
        .issuePair(adminId);
      const res = await app.inject({
        method: 'POST',
        url: '/api/admin/rbac/roles',
        payload: {},
        headers: {
          cookie: `access_token=${access}`,
          origin: 'https://evil.example',
        },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'csrf_rejected' });
    });

    it('answers 401 for an inactive user holding a valid token', async () => {
      const blocked = await createUser('inactive');
      await app.db.query(`UPDATE users SET status = 'pending' WHERE id = $1`, [
        blocked,
      ]);

      const res = await call('GET', '/api/admin/rbac/roles', { user: blocked });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'invalid_session' });
    });

    it('answers 401 for a valid token of a user that does not exist', async () => {
      const res = await call('GET', '/api/admin/rbac/roles', {
        user: '00000000-0000-4000-8000-0000000000ff',
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'invalid_session' });
    });

    it('answers 401 for a garbage access token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/rbac/roles',
        headers: { cookie: 'access_token=not-a-jwt' },
      });

      expect(res.statusCode).toBe(401);
    });

    it('answers 401 for a user who is no longer active', async () => {
      await app.db.query("UPDATE users SET status = 'pending' WHERE id = $1", [
        adminId,
      ]);

      const res = await asAdmin('GET', '/api/admin/rbac/roles');
      await app.db.query("UPDATE users SET status = 'active' WHERE id = $1", [
        adminId,
      ]);

      expect(res.statusCode).toBe(401);
    });
  });

  describe('roles', () => {
    it('creates, reads, replaces and deletes a role', async () => {
      const name = unique('editor');

      const created = await asAdmin('POST', '/api/admin/rbac/roles', {
        name: name.toUpperCase(),
        description: '  Edits things ',
      });
      expect(created.statusCode).toBe(201);
      const role = created.json();
      expect(role).toEqual({
        id: expect.any(String),
        name,
        description: 'Edits things',
      });

      const list = await asAdmin('GET', '/api/admin/rbac/roles');
      expect(list.statusCode).toBe(200);
      expect(list.json().map((r: { id: string }) => r.id)).toContain(role.id);

      const fetched = await asAdmin('GET', `/api/admin/rbac/roles/${role.id}`);
      expect(fetched.json()).toEqual(role);

      const renamed = unique('editor2');
      const replaced = await asAdmin(
        'PUT',
        `/api/admin/rbac/roles/${role.id}`,
        {
          name: renamed,
          description: '',
        },
      );
      expect(replaced.statusCode).toBe(200);
      expect(replaced.json()).toEqual({
        id: role.id,
        name: renamed,
        description: null,
      });

      const deleted = await asAdmin(
        'DELETE',
        `/api/admin/rbac/roles/${role.id}`,
      );
      expect(deleted.statusCode).toBe(204);
      expect(deleted.body).toBe('');

      const gone = await asAdmin('GET', `/api/admin/rbac/roles/${role.id}`);
      expect(gone.statusCode).toBe(404);
    });

    it('rejects a duplicate name (409) and invalid input (400)', async () => {
      const name = unique('dup');
      await asAdmin('POST', '/api/admin/rbac/roles', { name });

      const duplicate = await asAdmin('POST', '/api/admin/rbac/roles', {
        name,
      });
      expect(duplicate.statusCode).toBe(409);

      for (const payload of [
        { name: '' },
        { name: '1bad' },
        { name: 'x'.repeat(65) },
        { name: 'ok', description: 'x'.repeat(501) },
        {},
      ]) {
        const res = await asAdmin('POST', '/api/admin/rbac/roles', payload);
        expect([payload, res.statusCode]).toEqual([payload, 400]);
      }
    });

    it('answers 400 for a malformed id and 404 for an unknown one', async () => {
      const bad = await asAdmin('GET', '/api/admin/rbac/roles/not-a-uuid');
      expect(bad.statusCode).toBe(400);

      const unknown = await asAdmin(
        'DELETE',
        '/api/admin/rbac/roles/00000000-0000-4000-8000-000000000000',
      );
      expect(unknown.statusCode).toBe(404);
    });
  });

  describe('normalized action storage', () => {
    const PG_UNIQUE_VIOLATION = '23505';
    const PG_FOREIGN_KEY_VIOLATION = '23503';
    const PG_RESTRICT_VIOLATION = '23001';

    const sqlErrorCode = async (sql: string, params: unknown[]) => {
      try {
        await app.db.query(sql, params);
      } catch (error) {
        return (error as { code?: string }).code;
      }
      return undefined;
    };
    interface Created {
      id: string;
      name: string;
      actions: string[];
    }
    const create = async (path: string, payload: object) => {
      const res = await asAdmin('POST', `/api/admin/rbac/${path}`, payload);
      expect(res.statusCode).toBe(201);
      return res.json<Created>();
    };
    const permissionRows = async (permissionId: string) => {
      const rows: { action: string; position: number }[] = await app.db.query(
        `SELECT action, position FROM permission_actions
          WHERE permission_id = $1 ORDER BY position`,
        [permissionId],
      );
      return rows;
    };
    const grantRows = async (grantId: string) => {
      const rows: { action: string; permission_id: string }[] =
        await app.db.query(
          `SELECT pa.action, pa.permission_id
             FROM grant_actions ga
             JOIN permission_actions pa ON pa.id = ga.permission_action_id
            WHERE ga.grant_id = $1 ORDER BY pa.position`,
          [grantId],
        );
      return rows;
    };

    it('stores permission actions as rows in request order and syncs them on update', async () => {
      const permission = await create('permissions', {
        name: unique('perm'),
        actions: ['update', 'read', 'list'],
      });
      expect(await permissionRows(permission.id)).toEqual([
        { action: 'update', position: 0 },
        { action: 'read', position: 1 },
        { action: 'list', position: 2 },
      ]);

      const idsBefore: { action: string; id: string }[] = await app.db.query(
        'SELECT action, id FROM permission_actions WHERE permission_id = $1',
        [permission.id],
      );
      const updated = await asAdmin(
        'PUT',
        `/api/admin/rbac/permissions/${permission.id}`,
        { name: permission.name, actions: ['list', 'read', 'delete'] },
      );
      expect(updated.statusCode).toBe(200);
      expect(updated.json().actions).toEqual(['list', 'read', 'delete']);
      expect(await permissionRows(permission.id)).toEqual([
        { action: 'list', position: 0 },
        { action: 'read', position: 1 },
        { action: 'delete', position: 2 },
      ]);
      // Kept actions stay the same rows.
      const idsAfter: { action: string; id: string }[] = await app.db.query(
        'SELECT action, id FROM permission_actions WHERE permission_id = $1',
        [permission.id],
      );
      for (const kept of ['list', 'read']) {
        expect(idsAfter.find((r) => r.action === kept)?.id).toBe(
          idsBefore.find((r) => r.action === kept)?.id,
        );
      }

      const listed = await asAdmin('GET', '/api/admin/rbac/permissions');
      expect(
        listed.json().find((p: { id: string }) => p.id === permission.id)
          .actions,
      ).toEqual(['list', 'read', 'delete']);

      const deleted = await asAdmin(
        'DELETE',
        `/api/admin/rbac/permissions/${permission.id}`,
      );
      expect(deleted.statusCode).toBe(204);
      // ON DELETE CASCADE removes the action rows.
      expect(await permissionRows(permission.id)).toEqual([]);
    });

    it('stores explicit grant actions as rows and nothing for all-actions grants', async () => {
      const permission = await create('permissions', {
        name: unique('perm'),
        actions: ['read', 'update', 'delete'],
      });
      const explicitRole = await create('roles', { name: unique('explicit') });
      const allRole = await create('roles', { name: unique('all') });

      const explicit = await create('grants', {
        roleId: explicitRole.id,
        permissionId: permission.id,
        actions: ['delete', 'read'],
      });
      const all = await create('grants', {
        roleId: allRole.id,
        permissionId: permission.id,
      });

      expect(explicit.actions).toEqual(['read', 'delete']);
      expect(await grantRows(explicit.id)).toEqual([
        { action: 'read', permission_id: permission.id },
        { action: 'delete', permission_id: permission.id },
      ]);
      expect(await grantRows(all.id)).toEqual([]);
      const flags: { all_actions: boolean }[] = await app.db.query(
        'SELECT all_actions FROM grants WHERE id = $1',
        [all.id],
      );
      expect(flags[0].all_actions).toBe(true);

      // Replacing the grant swaps its rows; all-actions drops them.
      const replaced = await asAdmin(
        'PUT',
        `/api/admin/rbac/grants/${explicit.id}`,
        {
          roleId: explicitRole.id,
          permissionId: permission.id,
          actions: ['update'],
        },
      );
      expect(replaced.statusCode).toBe(200);
      expect(await grantRows(explicit.id)).toEqual([
        { action: 'update', permission_id: permission.id },
      ]);
      const toAll = await asAdmin(
        'PUT',
        `/api/admin/rbac/grants/${explicit.id}`,
        { roleId: explicitRole.id, permissionId: permission.id },
      );
      expect(toAll.json()).toMatchObject({
        allActions: true,
        actions: ['read', 'update', 'delete'],
      });
      expect(await grantRows(explicit.id)).toEqual([]);

      // An explicit action cannot be removed from the permission while used.
      await asAdmin('PUT', `/api/admin/rbac/grants/${explicit.id}`, {
        roleId: explicitRole.id,
        permissionId: permission.id,
        actions: ['update'],
      });
      const blocked = await asAdmin(
        'PUT',
        `/api/admin/rbac/permissions/${permission.id}`,
        { name: permission.name, actions: ['read', 'delete'] },
      );
      expect(blocked.statusCode).toBe(409);
      expect(await permissionRows(permission.id)).toHaveLength(3);

      // Deleting a grant removes its rows but keeps the permission's actions.
      expect(
        (await asAdmin('DELETE', `/api/admin/rbac/grants/${explicit.id}`))
          .statusCode,
      ).toBe(204);
      expect(await grantRows(explicit.id)).toEqual([]);
      expect(await permissionRows(permission.id)).toHaveLength(3);

      await asAdmin('DELETE', `/api/admin/rbac/grants/${all.id}`);
      await asAdmin('DELETE', `/api/admin/rbac/permissions/${permission.id}`);
    });

    it('enforces foreign keys and uniqueness in the database', async () => {
      const permission = await create('permissions', {
        name: unique('perm'),
        actions: ['read'],
      });
      const role = await create('roles', { name: unique('fk') });
      const grant = await create('grants', {
        roleId: role.id,
        permissionId: permission.id,
        actions: ['read'],
      });
      const ghost = '00000000-0000-4000-8000-000000000000';
      const actionId: { id: string }[] = await app.db.query(
        'SELECT id FROM permission_actions WHERE permission_id = $1',
        [permission.id],
      );

      // permission_actions: unique per permission, permission must exist.
      expect(
        await sqlErrorCode(
          `INSERT INTO permission_actions (permission_id, action) VALUES ($1, 'read')`,
          [permission.id],
        ),
      ).toBe(PG_UNIQUE_VIOLATION);
      expect(
        await sqlErrorCode(
          `INSERT INTO permission_actions (permission_id, action) VALUES ($1, 'read')`,
          [ghost],
        ),
      ).toBe(PG_FOREIGN_KEY_VIOLATION);

      // grant_actions: both sides must exist and a pair is stored once.
      expect(
        await sqlErrorCode(
          'INSERT INTO grant_actions (grant_id, permission_action_id) VALUES ($1, $2)',
          [grant.id, ghost],
        ),
      ).toBe(PG_FOREIGN_KEY_VIOLATION);
      expect(
        await sqlErrorCode(
          'INSERT INTO grant_actions (grant_id, permission_action_id) VALUES ($1, $2)',
          [ghost, actionId[0].id],
        ),
      ).toBe(PG_FOREIGN_KEY_VIOLATION);
      expect(
        await sqlErrorCode(
          'INSERT INTO grant_actions (grant_id, permission_action_id) VALUES ($1, $2)',
          [grant.id, actionId[0].id],
        ),
      ).toBe(PG_UNIQUE_VIOLATION);

      // grants: one per role-permission pair; the permission cannot be deleted under it.
      expect(
        await sqlErrorCode(
          'INSERT INTO grants (role_id, permission_id) VALUES ($1, $2)',
          [role.id, permission.id],
        ),
      ).toBe(PG_UNIQUE_VIOLATION);
      expect(
        await sqlErrorCode('DELETE FROM permissions WHERE id = $1', [
          permission.id,
        ]),
      ).toBe(PG_RESTRICT_VIOLATION);

      await asAdmin('DELETE', `/api/admin/rbac/grants/${grant.id}`);
      await asAdmin('DELETE', `/api/admin/rbac/permissions/${permission.id}`);
    });

    it('authorizes through grant_actions: explicit actions only, all-actions follow the permission', async () => {
      await ensurePermission(app.db, 'rbac', ['manage']);
      const manager = await createUser('explicit-mgr');
      const role = await create('roles', { name: unique('explicit-mgr') });
      const none = await createUser('no-grant');
      const noGrantRole = await create('roles', { name: unique('no-grant') });
      const other = await create('permissions', {
        name: unique('other'),
        actions: ['manage'],
      });
      // Same action name on another permission must not open rbac.
      const foreign = await create('grants', {
        roleId: noGrantRole.id,
        permissionId: other.id,
        actions: ['manage'],
      });
      const explicit = await insertGrant(app.db, role.id, 'rbac', ['manage']);
      await app.db.query(
        'INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2), ($3, $4)',
        [manager, role.id, none, noGrantRole.id],
      );
      await bumpVersion();

      const allowed = await call('GET', '/api/admin/rbac/roles', {
        user: manager,
      });
      expect(allowed.statusCode).toBe(200);
      const denied = await call('GET', '/api/admin/rbac/roles', { user: none });
      expect(denied.statusCode).toBe(403);

      // Dropping the row removes the access once the policy version moves.
      await app.db.query('DELETE FROM grant_actions WHERE grant_id = $1', [
        explicit,
      ]);
      await bumpVersion();
      const revoked = await call('GET', '/api/admin/rbac/roles', {
        user: manager,
      });
      expect(revoked.statusCode).toBe(403);

      await app.db.query('DELETE FROM user_roles WHERE user_id IN ($1, $2)', [
        manager,
        none,
      ]);
      await app.db.query('DELETE FROM grants WHERE id = $1', [explicit]);
      await asAdmin('DELETE', `/api/admin/rbac/grants/${foreign.id}`);
      await asAdmin('DELETE', `/api/admin/rbac/permissions/${other.id}`);
    });
  });

  describe('permissions and grants', () => {
    it('manages permissions with unique actions', async () => {
      const name = unique('perm');
      const created = await asAdmin('POST', '/api/admin/rbac/permissions', {
        name,
        actions: ['Read', 'update'],
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({
        name,
        actions: ['read', 'update'],
      });

      const duplicates = await asAdmin('POST', '/api/admin/rbac/permissions', {
        name: unique('perm'),
        actions: ['read', 'READ'],
      });
      expect(duplicates.statusCode).toBe(400);

      const empty = await asAdmin('POST', '/api/admin/rbac/permissions', {
        name: unique('perm'),
        actions: [],
      });
      expect(empty.statusCode).toBe(400);

      const id = created.json().id;
      const deleted = await asAdmin(
        'DELETE',
        `/api/admin/rbac/permissions/${id}`,
      );
      expect(deleted.statusCode).toBe(204);
    });

    it('covers grants: all actions, explicit actions, conflicts and in-use checks', async () => {
      const permission = (
        await asAdmin('POST', '/api/admin/rbac/permissions', {
          name: unique('perm'),
          actions: ['read', 'update'],
        })
      ).json();
      const allRole = (
        await asAdmin('POST', '/api/admin/rbac/roles', { name: unique('all') })
      ).json();
      const someRole = (
        await asAdmin('POST', '/api/admin/rbac/roles', { name: unique('some') })
      ).json();

      // Omitted actions mean all current and future actions.
      const all = await asAdmin('POST', '/api/admin/rbac/grants', {
        roleId: allRole.id,
        permissionId: permission.id,
      });
      expect(all.statusCode).toBe(201);
      expect(all.json()).toMatchObject({
        allActions: true,
        actions: ['read', 'update'],
      });

      const some = await asAdmin('POST', '/api/admin/rbac/grants', {
        roleId: someRole.id,
        permissionId: permission.id,
        actions: ['update'],
      });
      expect(some.statusCode).toBe(201);
      expect(some.json()).toMatchObject({
        allActions: false,
        actions: ['update'],
      });

      // One grant per role-permission pair.
      const again = await asAdmin('POST', '/api/admin/rbac/grants', {
        roleId: someRole.id,
        permissionId: permission.id,
      });
      expect(again.statusCode).toBe(409);

      // Actions must belong to the permission.
      const foreign = await asAdmin(
        'PUT',
        `/api/admin/rbac/grants/${some.json().id}`,
        {
          roleId: someRole.id,
          permissionId: permission.id,
          actions: ['purge'],
        },
      );
      expect(foreign.statusCode).toBe(400);

      // Unknown references.
      const missing = await asAdmin('POST', '/api/admin/rbac/grants', {
        roleId: '00000000-0000-4000-8000-000000000000',
        permissionId: permission.id,
      });
      expect(missing.statusCode).toBe(404);

      // An explicit grant blocks removing its action; an all-actions grant does not.
      const removeUsed = await asAdmin(
        'PUT',
        `/api/admin/rbac/permissions/${permission.id}`,
        { name: permission.name, actions: ['read'] },
      );
      expect(removeUsed.statusCode).toBe(409);

      const addAction = await asAdmin(
        'PUT',
        `/api/admin/rbac/permissions/${permission.id}`,
        { name: permission.name, actions: ['read', 'update', 'list'] },
      );
      expect(addAction.statusCode).toBe(200);
      const followed = await asAdmin(
        'GET',
        `/api/admin/rbac/grants/${all.json().id}`,
      );
      expect(followed.json().actions).toEqual(['read', 'update', 'list']);

      // Neither role nor permission can go while grants reference them.
      const roleInUse = await asAdmin(
        'DELETE',
        `/api/admin/rbac/roles/${allRole.id}`,
      );
      expect(roleInUse.statusCode).toBe(409);
      const permissionInUse = await asAdmin(
        'DELETE',
        `/api/admin/rbac/permissions/${permission.id}`,
      );
      expect(permissionInUse.statusCode).toBe(409);

      for (const grant of [all, some]) {
        const res = await asAdmin(
          'DELETE',
          `/api/admin/rbac/grants/${grant.json().id}`,
        );
        expect(res.statusCode).toBe(204);
      }
      expect(
        (
          await asAdmin(
            'DELETE',
            `/api/admin/rbac/permissions/${permission.id}`,
          )
        ).statusCode,
      ).toBe(204);
    });
  });

  describe('user roles and policy changes', () => {
    it('applies role changes on the next request, without a restart', async () => {
      const userId = await createUser('delegate');

      // No roles: denied.
      expect(
        (await call('GET', '/api/admin/rbac/roles', { user: userId }))
          .statusCode,
      ).toBe(403);

      // Granting the admin role takes effect immediately.
      const assigned = await asAdmin(
        'PUT',
        `/api/admin/rbac/users/${userId}/roles`,
        {
          roleIds: [adminRoleId],
        },
      );
      expect(assigned.statusCode).toBe(200);
      expect(assigned.json()).toEqual({ userId, roleIds: [adminRoleId] });
      expect(
        (await call('GET', '/api/admin/rbac/roles', { user: userId }))
          .statusCode,
      ).toBe(200);

      const read = await asAdmin(
        'GET',
        `/api/admin/rbac/users/${userId}/roles`,
      );
      expect(read.json()).toEqual({ userId, roleIds: [adminRoleId] });

      // An empty list removes all access.
      const cleared = await asAdmin(
        'PUT',
        `/api/admin/rbac/users/${userId}/roles`,
        {
          roleIds: [],
        },
      );
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json()).toEqual({ userId, roleIds: [] });
      expect(
        (await call('GET', '/api/admin/rbac/roles', { user: userId }))
          .statusCode,
      ).toBe(403);
    });

    it('picks up a policy change written straight to the database', async () => {
      const userId = await createUser('direct');
      await call('GET', '/api/admin/rbac/roles', { user: userId }); // snapshot is warm

      await app.db.query(
        `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)`,
        [userId, adminRoleId],
      );
      await bumpVersion();

      expect(
        (await call('GET', '/api/admin/rbac/roles', { user: userId }))
          .statusCode,
      ).toBe(200);
    });

    it('rejects duplicate and unknown role ids (400) and an unknown user (404)', async () => {
      const dup = await asAdmin(
        'PUT',
        `/api/admin/rbac/users/${plainUserId}/roles`,
        {
          roleIds: [adminRoleId, adminRoleId],
        },
      );
      expect(dup.statusCode).toBe(400);

      const unknownRole = await asAdmin(
        'PUT',
        `/api/admin/rbac/users/${plainUserId}/roles`,
        { roleIds: ['00000000-0000-4000-8000-000000000000'] },
      );
      expect(unknownRole.statusCode).toBe(400);

      const unknownUser = await asAdmin(
        'GET',
        '/api/admin/rbac/users/00000000-0000-4000-8000-000000000000/roles',
      );
      expect(unknownUser.statusCode).toBe(404);
    });

    it('increments the policy version with every admin change', async () => {
      const before: { version: number }[] = await app.db.query(
        'SELECT version FROM rbac_policy_state WHERE id = 1',
      );

      await asAdmin('POST', '/api/admin/rbac/roles', {
        name: unique('versioned'),
      });
      // A rejected change must not bump it.
      await asAdmin('POST', '/api/admin/rbac/roles', { name: '' });

      const after: { version: number }[] = await app.db.query(
        'SELECT version FROM rbac_policy_state WHERE id = 1',
      );
      expect(after[0].version).toBe(before[0].version + 1);
    });
  });

  describe('default role on activation', () => {
    it('gives a newly registered active user the user role', async () => {
      const email = `${unique('signup')}${DOMAIN}`;

      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email, password: 'Passw0rd-e2e' },
      });
      expect(res.statusCode).toBe(201);

      const roles: { name: string }[] = await app.db.query(
        `SELECT r.name FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = $1`,
        [res.json().id],
      );
      expect(roles.map((r) => r.name)).toEqual(['user']);
    });
  });
});
