import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Moves the `varchar[]` action lists of RBAC into relational tables so the
 * database can enforce them with foreign keys:
 *
 * - `permission_actions(id, permission_id, action, position)` replaces
 *   `permissions.actions`; `position` keeps the order the API reports.
 * - `role_grants` becomes `grants`; `grant_actions(grant_id,
 *   permission_action_id)` replaces its explicit `actions` list
 *   (`all_actions` grants have none).
 *
 * Existing data is carried over in both directions. Constraint and index
 * names follow TypeORM's naming for the new table names, so
 * `migration:generate` stays empty.
 */
export class NormalizeRbacActions1803000000000 implements MigrationInterface {
  name = 'NormalizeRbacActions1803000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "permission_actions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "permission_id" uuid NOT NULL, "action" character varying(64) NOT NULL, "position" integer NOT NULL DEFAULT '0', CONSTRAINT "UQ_ec89dbe9453a00094d2a48b4c87" UNIQUE ("permission_id", "action"), CONSTRAINT "PK_cae6310cc710b5f14dcb78c0766" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "permission_actions" ADD CONSTRAINT "FK_f6a0d0a3357be97b66e0d817aeb" FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `INSERT INTO "permission_actions" ("permission_id", "action", "position")
       SELECT p."id", a."action", (a."ord" - 1)::integer
         FROM "permissions" p
        CROSS JOIN LATERAL unnest(p."actions") WITH ORDINALITY AS a("action", "ord")
       ON CONFLICT ("permission_id", "action") DO NOTHING`,
    );

    await queryRunner.query(`ALTER TABLE "role_grants" RENAME TO "grants"`);
    await queryRunner.query(
      `ALTER TABLE "grants" RENAME CONSTRAINT "PK_f7cf33da46b9f884f2d459e0eff" TO "PK_a25f5f89eff8b3277f7969b7094"`,
    );
    await queryRunner.query(
      `ALTER TABLE "grants" RENAME CONSTRAINT "UQ_f65406372fd4d5a1d02c6b8cb60" TO "UQ_65e764f8f457f41ccfe8e6c6cdb"`,
    );
    await queryRunner.query(
      `ALTER TABLE "grants" RENAME CONSTRAINT "FK_1364a7f427667b708054002b26c" TO "FK_6ad105ae2334a61cb9e149dfd39"`,
    );
    await queryRunner.query(
      `ALTER TABLE "grants" RENAME CONSTRAINT "FK_4dc7851e85473dd378ddf82efc2" TO "FK_d05abea3378df765d5d0e4bb585"`,
    );
    await queryRunner.query(
      `ALTER INDEX "IDX_4dc7851e85473dd378ddf82efc" RENAME TO "IDX_d05abea3378df765d5d0e4bb58"`,
    );

    await queryRunner.query(
      `CREATE TABLE "grant_actions" ("grant_id" uuid NOT NULL, "permission_action_id" uuid NOT NULL, CONSTRAINT "PK_e94f346e9e9169ac6433f2139a6" PRIMARY KEY ("grant_id", "permission_action_id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_254cceacc5f3a85da1eb85781e" ON "grant_actions" ("permission_action_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "grant_actions" ADD CONSTRAINT "FK_526285225073d1d4b9d7daa87bb" FOREIGN KEY ("grant_id") REFERENCES "grants"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "grant_actions" ADD CONSTRAINT "FK_254cceacc5f3a85da1eb85781e2" FOREIGN KEY ("permission_action_id") REFERENCES "permission_actions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // Grants for all actions follow the permission and carry no rows. Actions
    // that no longer belong to the permission are dropped by the inner join.
    await queryRunner.query(
      `INSERT INTO "grant_actions" ("grant_id", "permission_action_id")
       SELECT g."id", pa."id"
         FROM "grants" g
        CROSS JOIN LATERAL unnest(g."actions") AS a("action")
         JOIN "permission_actions" pa
           ON pa."permission_id" = g."permission_id" AND pa."action" = a."action"
        WHERE NOT g."all_actions"
       ON CONFLICT DO NOTHING`,
    );

    await queryRunner.query(`ALTER TABLE "grants" DROP COLUMN "actions"`);
    await queryRunner.query(`ALTER TABLE "permissions" DROP COLUMN "actions"`);

    // Running instances reload the policy from the new tables.
    await queryRunner.query(
      `UPDATE "rbac_policy_state" SET "version" = "version" + 1, "updated_at" = now() WHERE "id" = 1`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "permissions" ADD "actions" character varying(64) array NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `UPDATE "permissions" p
          SET "actions" = COALESCE(
            (SELECT array_agg(pa."action" ORDER BY pa."position")
               FROM "permission_actions" pa
              WHERE pa."permission_id" = p."id"), '{}')`,
    );
    await queryRunner.query(
      `ALTER TABLE "permissions" ALTER COLUMN "actions" DROP DEFAULT`,
    );

    await queryRunner.query(
      `ALTER TABLE "grants" ADD "actions" character varying(64) array NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `UPDATE "grants" g
          SET "actions" = COALESCE(
            (SELECT array_agg(pa."action" ORDER BY pa."position")
               FROM "grant_actions" ga
               JOIN "permission_actions" pa ON pa."id" = ga."permission_action_id"
              WHERE ga."grant_id" = g."id"), '{}')`,
    );

    await queryRunner.query(
      `ALTER TABLE "grant_actions" DROP CONSTRAINT "FK_254cceacc5f3a85da1eb85781e2"`,
    );
    await queryRunner.query(
      `ALTER TABLE "grant_actions" DROP CONSTRAINT "FK_526285225073d1d4b9d7daa87bb"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_254cceacc5f3a85da1eb85781e"`,
    );
    await queryRunner.query(`DROP TABLE "grant_actions"`);
    await queryRunner.query(
      `ALTER TABLE "permission_actions" DROP CONSTRAINT "FK_f6a0d0a3357be97b66e0d817aeb"`,
    );
    await queryRunner.query(`DROP TABLE "permission_actions"`);

    await queryRunner.query(
      `ALTER INDEX "IDX_d05abea3378df765d5d0e4bb58" RENAME TO "IDX_4dc7851e85473dd378ddf82efc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "grants" RENAME CONSTRAINT "FK_d05abea3378df765d5d0e4bb585" TO "FK_4dc7851e85473dd378ddf82efc2"`,
    );
    await queryRunner.query(
      `ALTER TABLE "grants" RENAME CONSTRAINT "FK_6ad105ae2334a61cb9e149dfd39" TO "FK_1364a7f427667b708054002b26c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "grants" RENAME CONSTRAINT "UQ_65e764f8f457f41ccfe8e6c6cdb" TO "UQ_f65406372fd4d5a1d02c6b8cb60"`,
    );
    await queryRunner.query(
      `ALTER TABLE "grants" RENAME CONSTRAINT "PK_a25f5f89eff8b3277f7969b7094" TO "PK_f7cf33da46b9f884f2d459e0eff"`,
    );
    await queryRunner.query(`ALTER TABLE "grants" RENAME TO "role_grants"`);

    await queryRunner.query(
      `UPDATE "rbac_policy_state" SET "version" = "version" + 1, "updated_at" = now() WHERE "id" = 1`,
    );
  }
}
