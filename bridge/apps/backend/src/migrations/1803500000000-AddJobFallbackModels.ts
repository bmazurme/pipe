import { MigrationInterface, QueryRunner } from 'typeorm';

// A job's chain of spare models (when its provider refuses or runs out, the next model takes the task over).
export class AddJobFallbackModels1803500000000 implements MigrationInterface {
  name = 'AddJobFallbackModels1803500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "jobs" ADD "fallbackModels" character varying(16) array`,
    );
    await queryRunner.query(`ALTER TABLE "jobs" ADD "fallbackOfId" integer`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "jobs" DROP COLUMN "fallbackOfId"`);
    await queryRunner.query(`ALTER TABLE "jobs" DROP COLUMN "fallbackModels"`);
  }
}
