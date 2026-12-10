/** Anything with a pg-style `query`, such as a TypeORM `DataSource`. */
export interface SqlRunner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/**
 * Makes sure a permission exists and supports at least these actions.
 * Existing permissions keep their other actions and their order.
 */
export async function ensurePermission(
  db: SqlRunner,
  name: string,
  actions: string[],
): Promise<void> {
  await db.query(
    `INSERT INTO permissions (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
    [name],
  );
  await db.query(
    `INSERT INTO permission_actions (permission_id, action, position)
     SELECT p.id, a.action,
            COALESCE((SELECT max(position) + 1 FROM permission_actions
                       WHERE permission_id = p.id), 0) + (a.ord - 1)::integer
       FROM permissions p
      CROSS JOIN unnest($2::varchar[]) WITH ORDINALITY AS a(action, ord)
      WHERE p.name = $1
     ON CONFLICT (permission_id, action) DO NOTHING`,
    [name, actions],
  );
}

/**
 * Grants a role the given actions of a permission, or every action when
 * `actions` is `'all'`. Returns the grant id. Fails when an action is not
 * one the permission supports.
 */
export async function insertGrant(
  db: SqlRunner,
  roleId: string,
  permissionName: string,
  actions: string[] | 'all',
): Promise<string> {
  const rows = (await db.query(
    `INSERT INTO grants (role_id, permission_id, all_actions)
     SELECT $1, id, $2 FROM permissions WHERE name = $3
     RETURNING id`,
    [roleId, actions === 'all', permissionName],
  )) as { id: string }[];
  if (rows.length !== 1) {
    throw new Error(`Unknown permission "${permissionName}"`);
  }
  const grantId = rows[0].id;
  if (actions !== 'all' && actions.length > 0) {
    const inserted = (await db.query(
      `INSERT INTO grant_actions (grant_id, permission_action_id)
       SELECT $1, pa.id
         FROM permission_actions pa JOIN permissions p ON p.id = pa.permission_id
        WHERE p.name = $2 AND pa.action = ANY($3::varchar[])
       RETURNING permission_action_id`,
      [grantId, permissionName, actions],
    )) as unknown[];
    if (inserted.length !== new Set(actions).size) {
      throw new Error(
        `Actions ${actions.join(',')} are not all supported by "${permissionName}"`,
      );
    }
  }
  return grantId;
}

/** Action names of a permission, in its own order. */
export async function permissionActions(
  db: SqlRunner,
  permissionId: string,
): Promise<string[]> {
  const rows = (await db.query(
    `SELECT action FROM permission_actions WHERE permission_id = $1 ORDER BY position`,
    [permissionId],
  )) as { action: string }[];
  return rows.map((r) => r.action);
}
