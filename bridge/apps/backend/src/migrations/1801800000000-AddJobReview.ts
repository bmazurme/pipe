import { MigrationInterface, QueryRunner } from 'typeorm';

// The check of a job's result by a second model: what was asked at launch (jobs.reviewModel …), what the worker reported, and the same choice kept for the
// Lab tasks, the Lab schedules and the Improve settings that launch jobs. Every column is nullable: null = no check, the order that existed before.
export class AddJobReview1801800000000 implements MigrationInterface {
  name = 'AddJobReview1801800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "jobs" ADD "reviewModel" character varying(16), ADD "reviewProviderCredentialId" integer, ADD "reviewMaxRounds" smallint, ADD "reviewState" character varying(16), ADD "reviewRounds" smallint, ADD "reviewSummary" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "lab_runs" ADD "reviewModel" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "lab_schedules" ADD "reviewModel" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "reviewModel" character varying(16)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "reviewModel"`,
    );
    await queryRunner.query(
      `ALTER TABLE "lab_schedules" DROP COLUMN "reviewModel"`,
    );
    await queryRunner.query(`ALTER TABLE "lab_runs" DROP COLUMN "reviewModel"`);
    await queryRunner.query(
      `ALTER TABLE "jobs" DROP COLUMN "reviewSummary", DROP COLUMN "reviewRounds", DROP COLUMN "reviewState", DROP COLUMN "reviewMaxRounds", DROP COLUMN "reviewProviderCredentialId", DROP COLUMN "reviewModel"`,
    );
  }
}
