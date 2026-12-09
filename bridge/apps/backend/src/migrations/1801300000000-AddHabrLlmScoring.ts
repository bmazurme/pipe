import { MigrationInterface, QueryRunner } from 'typeorm';

// The Habr digest's rating by a model: the settings (on/off, the models to try, how the last attempt went) and the rating kept on each article.
export class AddHabrLlmScoring1801300000000 implements MigrationInterface {
  name = 'AddHabrLlmScoring1801300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "habr_settings" ADD "llmEnabled" boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_settings" ADD "llmModels" jsonb NOT NULL DEFAULT '["haiku","deepseek","qwen","gpt"]'`,
    );
    await queryRunner.query(`ALTER TABLE "habr_settings" ADD "llmStatus" text`);
    await queryRunner.query(`ALTER TABLE "habr_articles" ADD "llmScore" real`);
    await queryRunner.query(
      `ALTER TABLE "habr_articles" ADD "llmReason" character varying(160)`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_articles" ADD "llmModel" character varying(16)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "habr_articles" DROP COLUMN "llmModel"`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_articles" DROP COLUMN "llmReason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_articles" DROP COLUMN "llmScore"`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_settings" DROP COLUMN "llmStatus"`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_settings" DROP COLUMN "llmModels"`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_settings" DROP COLUMN "llmEnabled"`,
    );
  }
}
