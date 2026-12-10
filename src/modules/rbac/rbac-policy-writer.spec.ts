/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { EntityManager } from 'typeorm';

import { GrantAction } from './entities/grant-action.entity';
import { PermissionAction } from './entities/permission-action.entity';
import { Permission } from './entities/permission.entity';
import {
  grantActionNames,
  insertGrants,
  permissionActionNames,
  replaceGrantActions,
  syncPermissionActions,
} from './rbac-policy-writer';

const permission = (): Permission =>
  ({
    id: 'perm',
    name: 'users',
    permissionActions: [
      { id: 'pa-update', permissionId: 'perm', action: 'update', position: 1 },
      { id: 'pa-read', permissionId: 'perm', action: 'read', position: 0 },
    ],
  }) as Permission;

function managerMock() {
  const manager = {
    create: jest.fn((_entity: unknown, data: object) => ({ ...data })),
    save: jest.fn((_entity: unknown, rows: object[]) =>
      Promise.resolve(rows.map((row, i) => ({ id: `row-${i}`, ...row }))),
    ),
    insert: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  return { manager, em: manager as unknown as EntityManager };
}

describe('rbac policy writer', () => {
  it('lists permission actions in position order', () => {
    expect(permissionActionNames(permission())).toEqual(['read', 'update']);
  });

  it('lists grant actions in the permission position order', () => {
    const grant = {
      grantActions: [
        { permissionAction: { action: 'update', position: 1 } },
        { permissionAction: { action: 'read', position: 0 } },
      ],
    };
    expect(grantActionNames(grant as never)).toEqual(['read', 'update']);
  });

  it('inserts grant action rows only for explicit grants', async () => {
    const { manager, em } = managerMock();

    await insertGrants(em, [
      { roleId: 'r1', permission: permission(), actions: ['update'] },
      { roleId: 'r2', permission: permission() },
      { roleId: 'r3', permission: permission(), actions: [] },
    ]);

    expect(manager.save.mock.calls[0][1]).toEqual([
      { roleId: 'r1', permissionId: 'perm', allActions: false },
      { roleId: 'r2', permissionId: 'perm', allActions: true },
      { roleId: 'r3', permissionId: 'perm', allActions: true },
    ]);
    expect(manager.insert).toHaveBeenCalledTimes(1);
    expect(manager.insert).toHaveBeenCalledWith(GrantAction, [
      { grantId: 'row-0', permissionActionId: 'pa-update' },
    ]);
  });

  it('refuses an action that is not one of the permission’s', async () => {
    const { manager, em } = managerMock();

    await expect(
      insertGrants(em, [
        { roleId: 'r', permission: permission(), actions: ['purge'] },
      ]),
    ).rejects.toThrow('does not belong to permission "users"');
    expect(manager.insert).not.toHaveBeenCalled();
  });

  it('replaces grant actions: deletes the old rows first, inserts none for all-actions', async () => {
    const { manager, em } = managerMock();

    await replaceGrantActions(em, 'g1', permission(), ['read']);
    expect(manager.delete).toHaveBeenCalledWith(GrantAction, {
      grantId: 'g1',
    });
    expect(manager.insert).toHaveBeenCalledWith(GrantAction, [
      { grantId: 'g1', permissionActionId: 'pa-read' },
    ]);

    manager.insert.mockClear();
    await replaceGrantActions(em, 'g1', permission(), []);
    expect(manager.insert).not.toHaveBeenCalled();
  });

  it('syncs permission actions: deletes removed, keeps and repositions existing, creates new', async () => {
    const { manager, em } = managerMock();

    await syncPermissionActions(em, permission(), ['list', 'update']);

    expect(manager.delete).toHaveBeenCalledWith(PermissionAction, {
      id: expect.objectContaining({ _value: ['pa-read'] }),
    });
    const saved = manager.save.mock.calls[0][1] as PermissionAction[];
    expect(saved).toEqual([
      { permissionId: 'perm', action: 'list', position: 0 },
      expect.objectContaining({ id: 'pa-update', position: 1 }),
    ]);
  });

  it('does not delete anything when no action is removed', async () => {
    const { manager, em } = managerMock();

    await syncPermissionActions(em, permission(), ['update', 'read']);

    expect(manager.delete).not.toHaveBeenCalled();
  });
});
