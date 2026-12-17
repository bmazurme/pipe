import { MigrationInterface, QueryRunner } from 'typeorm';

// Diagnosis issues for failure causes that keep repeating: the owner's switch (off by default) and when each cause was last filed.
export class AddImproveFailureIssues1802000000000 implements MigrationInterface {
  name = 'AddImproveFailureIssues1802000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "autoFileFailureIssues" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "failureIssuesFiledAt" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "failureIssuesFiledAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "autoFileFailureIssues"`,
    );
  }
}
