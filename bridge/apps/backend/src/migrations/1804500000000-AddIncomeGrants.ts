import { MigrationInterface, QueryRunner } from 'typeorm';

// Income, stage 5: grant calls collected from the sources, and the state of each outside source.
export class AddIncomeGrants1804500000000 implements MigrationInterface {
  name = 'AddIncomeGrants1804500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "income_grants" (
        "id" SERIAL NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "source" character varying(16) NOT NULL,
        "externalId" character varying(160) NOT NULL,
        "title" character varying(300) NOT NULL,
        "url" character varying(500) NOT NULL,
        "summary" text NOT NULL DEFAULT '',
        "status" text NOT NULL DEFAULT '',
        "isOpen" boolean NOT NULL DEFAULT false,
        "deadline" date,
        "seenAt" TIMESTAMP NOT NULL,
        "openedAt" TIMESTAMP,
        "mark" character varying(16) NOT NULL DEFAULT 'new',
        "remindedDays" smallint,
        CONSTRAINT "PK_income_grants" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_income_grants_source_external" ON "income_grants" ("source", "externalId")`,
    );
    await queryRunner.query(
      `CREATE TABLE "income_sources" (
        "key" character varying(32) NOT NULL,
        "firstAttemptAt" TIMESTAMP,
        "lastAttemptAt" TIMESTAMP,
        "lastOkAt" TIMESTAMP,
        "lastError" text,
        "items" integer NOT NULL DEFAULT 0,
        "alertedAt" TIMESTAMP,
        CONSTRAINT "PK_income_sources" PRIMARY KEY ("key")
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "income_sources"`);
    await queryRunner.query(`DROP INDEX "IDX_income_grants_source_external"`);
    await queryRunner.query(`DROP TABLE "income_grants"`);
  }
}
