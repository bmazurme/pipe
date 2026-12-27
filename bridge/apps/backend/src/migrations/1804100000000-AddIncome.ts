import { MigrationInterface, QueryRunner } from 'typeorm';

// The Income module (INCOME-PLAN.md, stage 1): its settings (one row), its own dictionary and the owner's notes.
export class AddIncome1804100000000 implements MigrationInterface {
  name = 'AddIncome1804100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "income_settings" (
        "id" integer NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "hoursPerWeek" smallint NOT NULL DEFAULT 10,
        "minHourlyRate" integer,
        "minProjectBudget" integer,
        "remote" character varying(16) NOT NULL DEFAULT 'preferred',
        "models" jsonb NOT NULL,
        "weeklyLlmLimit" integer NOT NULL DEFAULT 300,
        "digestHour" smallint NOT NULL DEFAULT 10,
        "digestSize" smallint NOT NULL DEFAULT 5,
        "ideasWeekday" smallint NOT NULL DEFAULT 1,
        "timezone" character varying(64) NOT NULL DEFAULT 'Europe/Moscow',
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_income_settings" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE TABLE "income_dictionary" (
        "id" SERIAL NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "term" character varying(255) NOT NULL,
        "placeholder" character varying(64) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_income_dictionary" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_income_dictionary_term" ON "income_dictionary" ("term")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_income_dictionary_placeholder" ON "income_dictionary" ("placeholder")`,
    );
    await queryRunner.query(
      `CREATE TABLE "income_notes" (
        "id" SERIAL NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "text" text NOT NULL,
        "source" character varying(16) NOT NULL DEFAULT 'page',
        CONSTRAINT "PK_income_notes" PRIMARY KEY ("id")
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "income_notes"`);
    await queryRunner.query(`DROP INDEX "IDX_income_dictionary_placeholder"`);
    await queryRunner.query(`DROP INDEX "IDX_income_dictionary_term"`);
    await queryRunner.query(`DROP TABLE "income_dictionary"`);
    await queryRunner.query(`DROP TABLE "income_settings"`);
  }
}
