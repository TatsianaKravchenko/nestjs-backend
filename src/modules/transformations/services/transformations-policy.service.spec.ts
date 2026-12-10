/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { Logger } from '@nestjs/common';

import { Permission } from '@/modules/rbac/entities/permission.entity';
import { GrantAction } from '@/modules/rbac/entities/grant-action.entity';
import { Grant } from '@/modules/rbac/entities/grant.entity';
import { Role } from '@/modules/rbac/entities/role.entity';
import {
  bumpPolicyVersion,
  lockPolicyVersion,
} from '@/modules/rbac/policy-version';

import { TransformationsPolicyService } from './transformations-policy.service';

jest.mock('@/modules/rbac/policy-version');

const USER_ROLE = { id: 'role-user', name: 'user' };
const ADMIN_ROLE = { id: 'role-admin', name: 'admin' };

describe('TransformationsPolicyService', () => {
  const manager = {
    existsBy: jest.fn(),
    findOneBy: jest.fn(),
    create: jest.fn((_type: unknown, data: object) => ({ ...data })),
    save: jest.fn(),
    insert: jest.fn(),
  };
  const dataSource = {
    transaction: jest.fn((work: (m: typeof manager) => unknown) =>
      work(manager),
    ),
  };
  const snapshot = { reload: jest.fn() };
  const rbacBootstrap = { bootstrap: jest.fn() };
  let service: TransformationsPolicyService;
  let roles: Record<string, unknown>;
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    roles = { user: USER_ROLE, admin: ADMIN_ROLE };
    manager.existsBy.mockResolvedValue(false);
    manager.findOneBy.mockImplementation(
      (_type: unknown, where: { name: string }) =>
        Promise.resolve(roles[where.name] ?? null),
    );
    // Like TypeORM: assigns ids, also to cascaded permission actions.
    manager.save.mockImplementation(
      (type: unknown, rows: Record<string, unknown>[]) =>
        Promise.resolve(
          rows.map((row, i) => ({
            ...row,
            id: type === Permission ? 'perm-1' : `grant-${i + 1}`,
            ...(row.permissionActions
              ? {
                  permissionActions: (row.permissionActions as object[]).map(
                    (a, j) => ({ ...a, id: `pa-${j}` }),
                  ),
                }
              : {}),
          })),
        ),
    );
    manager.insert.mockResolvedValue(undefined);
    (lockPolicyVersion as jest.Mock).mockResolvedValue(1);
    (bumpPolicyVersion as jest.Mock).mockResolvedValue(2);
    rbacBootstrap.bootstrap.mockResolvedValue(false);
    service = new TransformationsPolicyService(
      dataSource as never,
      snapshot as never,
      rbacBootstrap as never,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('ensure', () => {
    it('creates the permission with its five actions and grants the roles on first setup', async () => {
      await expect(service.ensure()).resolves.toBe('created');

      expect(lockPolicyVersion).toHaveBeenCalled();
      const permissions = manager.save.mock.calls.find(
        ([type]) => type === Permission,
      )?.[1] as { name: string; permissionActions: object[] }[];
      expect(permissions[0].name).toBe('transformations');
      expect(permissions[0].permissionActions).toEqual([
        { action: 'convert', position: 0 },
        { action: 'history', position: 1 },
        { action: 'history_any', position: 2 },
        { action: 'download', position: 3 },
        { action: 'download_any', position: 4 },
      ]);
      const grants = manager.save.mock.calls.find(
        ([type]) => type === Grant,
      )?.[1];
      expect(grants).toEqual([
        { roleId: 'role-user', permissionId: 'perm-1', allActions: false },
        { roleId: 'role-admin', permissionId: 'perm-1', allActions: true },
      ]);
      // Only the explicit user grant gets action rows: convert, history, download.
      expect(manager.insert).toHaveBeenCalledTimes(1);
      expect(manager.insert).toHaveBeenCalledWith(GrantAction, [
        { grantId: 'grant-1', permissionActionId: 'pa-0' },
        { grantId: 'grant-1', permissionActionId: 'pa-1' },
        { grantId: 'grant-1', permissionActionId: 'pa-3' },
      ]);
      expect(bumpPolicyVersion).toHaveBeenCalledTimes(1);
    });

    it('does not give the user role the *_any actions', async () => {
      await service.ensure();
      const rows = manager.insert.mock.calls[0][1] as {
        permissionActionId: string;
      }[];
      // history_any is pa-2 and download_any is pa-4.
      const ids = rows.map((r) => r.permissionActionId);
      expect(ids).not.toContain('pa-2');
      expect(ids).not.toContain('pa-4');
    });

    it('grants only the user role when there is no admin role', async () => {
      delete roles.admin;

      await expect(service.ensure()).resolves.toBe('created');

      const grants = manager.save.mock.calls.find(
        ([type]) => type === Grant,
      )?.[1];
      expect(grants).toHaveLength(1);
      expect(grants[0].roleId).toBe('role-user');
    });

    it('does nothing when the permission already exists: removed grants are not restored', async () => {
      manager.existsBy.mockResolvedValue(true);

      await expect(service.ensure()).resolves.toBe('exists');

      expect(manager.existsBy).toHaveBeenCalledWith(Permission, {
        name: 'transformations',
      });
      expect(manager.save).not.toHaveBeenCalled();
      expect(bumpPolicyVersion).not.toHaveBeenCalled();
    });

    it('creates nothing when the user role is missing', async () => {
      delete roles.user;

      await expect(service.ensure()).resolves.toBe('user_role_missing');

      expect(manager.findOneBy).toHaveBeenCalledWith(Role, { name: 'user' });
      expect(manager.save).not.toHaveBeenCalled();
      expect(bumpPolicyVersion).not.toHaveBeenCalled();
    });
  });

  describe('onApplicationBootstrap', () => {
    it('runs the initial RBAC setup first, then its own, and reloads the policy once created', async () => {
      const order: string[] = [];
      rbacBootstrap.bootstrap.mockImplementation(() => {
        order.push('rbac');
        return Promise.resolve(true);
      });
      jest.spyOn(service, 'ensure').mockImplementation(() => {
        order.push('transformations');
        return Promise.resolve('created');
      });

      await service.onApplicationBootstrap();

      expect(order).toEqual(['rbac', 'transformations']);
      expect(snapshot.reload).toHaveBeenCalledTimes(2);
    });

    it('does not reload the policy when nothing changed', async () => {
      jest.spyOn(service, 'ensure').mockResolvedValue('exists');
      await service.onApplicationBootstrap();
      expect(snapshot.reload).not.toHaveBeenCalled();
    });

    it('does not reload when the user role is missing (readiness reports it)', async () => {
      jest.spyOn(service, 'ensure').mockResolvedValue('user_role_missing');
      await service.onApplicationBootstrap();
      expect(snapshot.reload).not.toHaveBeenCalled();
    });

    it('never fails the application start', async () => {
      rbacBootstrap.bootstrap.mockRejectedValue(new Error('db down'));
      await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
      expect(errorLog).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'transformations.policy.setup_failed',
        }),
      );
    });
  });
});
