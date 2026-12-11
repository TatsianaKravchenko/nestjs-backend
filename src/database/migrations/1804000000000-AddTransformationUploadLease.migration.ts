import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Several application instances share the upload queue: a worker claims
 * `pending` rows with `FOR UPDATE SKIP LOCKED` and holds them through
 * `lease_until` while it uploads. An expired lease lets another instance take
 * the row over. A partial index serves the claim query (oldest pending first).
 */
export class AddTransformationUploadLease1804000000000 implements MigrationInterface {
  name = 'AddTransformationUploadLease1804000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "transformations" ADD "lease_until" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_transformations_pending_claim" ON "transformations" ("completed_at", "id") WHERE "storage_status" = 'pending'`,
    );
    await queryRunner.query(
      `ALTER TABLE "transformations" ADD CONSTRAINT "CHK_transformations_lease" CHECK ("lease_until" IS NULL OR "storage_status" = 'pending')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "transformations" DROP CONSTRAINT "CHK_transformations_lease"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_transformations_pending_claim"`,
    );
    await queryRunner.query(
      `ALTER TABLE "transformations" DROP COLUMN "lease_until"`,
    );
  }
}
