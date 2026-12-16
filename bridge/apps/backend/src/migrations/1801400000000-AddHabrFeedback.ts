import { MigrationInterface, QueryRunner } from 'typeorm';

// The owner's 👍/👎 under the Habr digest, kept on the article.
export class AddHabrFeedback1801400000000 implements MigrationInterface {
  name = 'AddHabrFeedback1801400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "habr_articles" ADD "feedback" smallint`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_articles" ADD "feedbackAt" TIMESTAMP`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "habr_articles" DROP COLUMN "feedbackAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "habr_articles" DROP COLUMN "feedback"`,
    );
  }
}
