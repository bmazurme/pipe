import { MigrationInterface, QueryRunner } from 'typeorm';

// Income, stage 2: the owner's own text about himself, the GitHub accounts for the import, and the catalog of assets.
export class AddIncomeProfileAssets1804200000000 implements MigrationInterface {
  name = 'AddIncomeProfileAssets1804200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "income_settings" ADD "profileText" text NOT NULL DEFAULT ''`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" ADD "githubLogins" jsonb NOT NULL DEFAULT '["bmazurme"]'`,
    );
    await queryRunner.query(
      `CREATE TABLE "income_assets" (
        "id" SERIAL NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "name" character varying(200) NOT NULL,
        "kind" character varying(16) NOT NULL DEFAULT 'project',
        "url" character varying(500),
        "description" text NOT NULL DEFAULT '',
        "status" character varying(16) NOT NULL DEFAULT 'active',
        "source" character varying(16) NOT NULL DEFAULT 'manual',
        CONSTRAINT "PK_income_assets" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_income_assets_url" ON "income_assets" ("url") WHERE "url" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_income_assets_url"`);
    await queryRunner.query(`DROP TABLE "income_assets"`);
    await queryRunner.query(
      `ALTER TABLE "income_settings" DROP COLUMN "githubLogins"`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" DROP COLUMN "profileText"`,
    );
  }
}
