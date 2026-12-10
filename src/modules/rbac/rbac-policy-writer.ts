import { EntityManager, In } from 'typeorm';

import { GrantAction } from './entities/grant-action.entity';
import { Grant } from './entities/grant.entity';
import { PermissionAction } from './entities/permission-action.entity';
import { Permission } from './entities/permission.entity';

export interface PermissionSpec {
  name: string;
  description: string | null;
  actions: string[];
}

export interface GrantSpec {
  roleId: string;
  /** Must be loaded with `permissionActions`. */
  permission: Permission;
  /** Omitted or empty means every current and future action. */
  actions?: string[];
}

/** Action names in the permission's own order. */
export function permissionActionNames(permission: Permission): string[] {
  return [...permission.permissionActions]
    .sort((a, b) => a.position - b.position)
    .map((a) => a.action);
}

/** Explicit action names of a grant loaded with `grantActions.permissionAction`. */
export function grantActionNames(grant: Grant): string[] {
  return grant.grantActions
    .map((ga) => ga.permissionAction)
    .sort((a, b) => a.position - b.position)
    .map((a) => a.action);
}

/** Creates permissions together with their action rows, in the given order. */
export function insertPermissions(
  manager: EntityManager,
  specs: PermissionSpec[],
): Promise<Permission[]> {
  return manager.save(
    Permission,
    specs.map((spec) =>
      manager.create(Permission, {
        name: spec.name,
        description: spec.description,
        permissionActions: spec.actions.map((action, position) =>
          manager.create(PermissionAction, { action, position }),
        ),
      }),
    ),
  );
}

/** Creates grants together with their explicit action rows, in the given order. */
export async function insertGrants(
  manager: EntityManager,
  specs: GrantSpec[],
): Promise<Grant[]> {
  const grants = await manager.save(
    Grant,
    specs.map((spec) =>
      manager.create(Grant, {
        roleId: spec.roleId,
        permissionId: spec.permission.id,
        allActions: !spec.actions?.length,
      }),
    ),
  );
  const rows = grants.flatMap((grant, i) =>
    grantActionRows(grant.id, specs[i].permission, specs[i].actions),
  );
  if (rows.length > 0) {
    await manager.insert(GrantAction, rows);
  }
  return grants;
}

/** Replaces the explicit actions of a grant; no actions leaves none (all-actions grant). */
export async function replaceGrantActions(
  manager: EntityManager,
  grantId: string,
  permission: Permission,
  actions: string[] | undefined,
): Promise<void> {
  await manager.delete(GrantAction, { grantId });
  const rows = grantActionRows(grantId, permission, actions);
  if (rows.length > 0) {
    await manager.insert(GrantAction, rows);
  }
}

/**
 * Makes the stored actions of a permission equal to `actions`: new ones are
 * inserted, kept ones are repositioned, missing ones are deleted. Returns the
 * resulting rows. The caller checks that no explicit grant uses a removed action.
 */
export async function syncPermissionActions(
  manager: EntityManager,
  permission: Permission,
  actions: string[],
): Promise<PermissionAction[]> {
  const existing = new Map(
    permission.permissionActions.map((row) => [row.action, row]),
  );
  const wanted = new Set(actions);
  const removed = permission.permissionActions.filter(
    (row) => !wanted.has(row.action),
  );
  if (removed.length > 0) {
    await manager.delete(PermissionAction, {
      id: In(removed.map((row) => row.id)),
    });
  }
  return manager.save(
    PermissionAction,
    actions.map((action, position) => {
      const row = existing.get(action);
      return row
        ? Object.assign(row, { position })
        : manager.create(PermissionAction, {
            permissionId: permission.id,
            action,
            position,
          });
    }),
  );
}

function grantActionRows(
  grantId: string,
  permission: Permission,
  actions: string[] | undefined,
): Pick<GrantAction, 'grantId' | 'permissionActionId'>[] {
  const ids = new Map(
    permission.permissionActions.map((row) => [row.action, row.id]),
  );
  return (actions ?? []).map((action) => {
    const permissionActionId = ids.get(action);
    if (!permissionActionId) {
      throw new Error(
        `Action "${action}" does not belong to permission "${permission.name}"`,
      );
    }
    return { grantId, permissionActionId };
  });
}
