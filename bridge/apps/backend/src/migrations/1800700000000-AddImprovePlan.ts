import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddImprovePlan1800700000000 implements MigrationInterface {
  name = 'AddImprovePlan1800700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "improve_runs" ADD "plan" jsonb`);
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "planBeforeRun" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "planBeforeRun"`,
    );
    await queryRunner.query(`ALTER TABLE "improve_runs" DROP COLUMN "plan"`);
  }
}
