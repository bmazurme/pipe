import { MigrationInterface, QueryRunner } from 'typeorm';

// «Chat only» workers: jobsEnabled = false takes no jobs (existing workers keep taking them).
export class AddWorkerJobsEnabled1803700000000 implements MigrationInterface {
  name = 'AddWorkerJobsEnabled1803700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "workers" ADD "jobsEnabled" boolean NOT NULL DEFAULT true`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "workers" DROP COLUMN "jobsEnabled"`);
  }
}
