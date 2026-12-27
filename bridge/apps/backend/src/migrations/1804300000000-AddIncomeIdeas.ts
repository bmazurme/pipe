import { MigrationInterface, QueryRunner } from 'typeorm';

// Income, stage 3: startup ideas, the weekly count of questions to the models, and the state of the weekly run.
export class AddIncomeIdeas1804300000000 implements MigrationInterface {
  name = 'AddIncomeIdeas1804300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "income_ideas" (
        "id" SERIAL NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "title" character varying(200) NOT NULL,
        "problem" text NOT NULL,
        "audience" text NOT NULL DEFAULT '',
        "whyOwner" text NOT NULL DEFAULT '',
        "firstStep" text NOT NULL DEFAULT '',
        "validation" text NOT NULL DEFAULT '',
        "revenue" text NOT NULL DEFAULT '',
        "effortHours" integer,
        "status" character varying(16) NOT NULL DEFAULT 'new',
        "feedbackNote" text,
        "parentId" integer,
        "iteration" smallint NOT NULL DEFAULT 1,
        "model" character varying(32) NOT NULL,
        "trigger" character varying(16) NOT NULL DEFAULT 'manual',
        CONSTRAINT "PK_income_ideas" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_income_ideas_status" ON "income_ideas" ("status")`,
    );
    await queryRunner.query(
      `CREATE TABLE "income_llm_usage" (
        "week" character varying(10) NOT NULL,
        "calls" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_income_llm_usage" PRIMARY KEY ("week")
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" ADD "ideasPerRun" smallint NOT NULL DEFAULT 4`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" ADD "lastIdeasDate" character varying(10)`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" ADD "lastIdeasAt" TIMESTAMP`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" ADD "lastIdeasStatus" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "income_settings" DROP COLUMN "lastIdeasStatus"`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" DROP COLUMN "lastIdeasAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" DROP COLUMN "lastIdeasDate"`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" DROP COLUMN "ideasPerRun"`,
    );
    await queryRunner.query(`DROP TABLE "income_llm_usage"`);
    await queryRunner.query(`DROP INDEX "IDX_income_ideas_status"`);
    await queryRunner.query(`DROP TABLE "income_ideas"`);
  }
}
