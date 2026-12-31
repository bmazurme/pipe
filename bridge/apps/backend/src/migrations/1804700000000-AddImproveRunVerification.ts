import { MigrationInterface, QueryRunner } from 'typeorm';

// The worker's check verdict of an Improve run (status, summary, not-verified list) for the Runs tab.
export class AddImproveRunVerification1804700000000 implements MigrationInterface {
  name = 'AddImproveRunVerification1804700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_runs" ADD "verification" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_runs" DROP COLUMN "verification"`,
    );
  }
}
