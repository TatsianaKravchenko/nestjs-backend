import { EntityManager } from 'typeorm';

import { RBAC_MANAGE_ACTION, RBAC_PERMISSION } from './rbac.constants';

/**
 * Is there an `active` user holding `rbac@manage` (through any role)? Blocked,
 * deleting and deleted users do not count. `exclude` ignores one user (the one
 * about to be blocked); `only` asks about one user.
 *
 * Callers hold the policy-version lock, so the answer cannot change under them.
 */
export async function hasActiveManageHolder(
  manager: EntityManager,
  filter: { exclude?: string; only?: string } = {},
): Promise<boolean> {
  const rows: unknown[] = await manager.query(
    `SELECT 1 FROM user_roles ur
       JOIN users u ON u.id = ur.user_id AND u.status = 'active'
       JOIN grants g ON g.role_id = ur.role_id
       JOIN permissions p ON p.id = g.permission_id
       JOIN permission_actions pa ON pa.permission_id = p.id AND pa.action = $2
      WHERE p.name = $1
        AND (g.all_actions OR EXISTS (
              SELECT 1 FROM grant_actions ga
               WHERE ga.grant_id = g.id AND ga.permission_action_id = pa.id))
        AND ($3::uuid IS NULL OR ur.user_id <> $3::uuid)
        AND ($4::uuid IS NULL OR ur.user_id = $4::uuid)
      LIMIT 1`,
    [
      RBAC_PERMISSION,
      RBAC_MANAGE_ACTION,
      filter.exclude ?? null,
      filter.only ?? null,
    ],
  );
  return rows.length > 0;
}
