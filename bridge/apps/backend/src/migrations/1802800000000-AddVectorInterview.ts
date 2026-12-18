import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector stage 2: the interview in Telegram — the questions asked and answered, and the settings that pace it.
export class AddVectorInterview1802800000000 implements MigrationInterface {
  name = 'AddVectorInterview1802800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" ADD "questionsPerDay" smallint NOT NULL DEFAULT 2, ADD "questionFromHour" smallint NOT NULL DEFAULT 10, ADD "questionToHour" smallint NOT NULL DEFAULT 20, ADD "answersToModel" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_questions" (
        "id" SERIAL NOT NULL,
        "templateId" character varying(40) NOT NULL,
        "skillId" character varying(48) NOT NULL,
        "dimension" character varying(16) NOT NULL,
        "text" text NOT NULL,
        "status" character varying(10) NOT NULL,
        "askedAt" TIMESTAMP NOT NULL,
        "answeredAt" TIMESTAMP,
        "telegramMessageId" integer,
        "answer" text,
        CONSTRAINT "PK_vector_questions" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_vector_questions_templateId" ON "vector_questions" ("templateId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_vector_questions_templateId"`);
    await queryRunner.query(`DROP TABLE "vector_questions"`);
    await queryRunner.query(
      `ALTER TABLE "vector_settings" DROP COLUMN "answersToModel", DROP COLUMN "questionToHour", DROP COLUMN "questionFromHour", DROP COLUMN "questionsPerDay"`,
    );
  }
}
