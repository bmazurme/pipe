import { MigrationInterface, QueryRunner } from 'typeorm';

// The weekly budget of Improve: the limit (0 = none) and when the owner was warned and when the budget paused the automation.
export class AddImproveBudget1802200000000 implements MigrationInterface {
  name = 'AddImproveBudget1802200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "weeklyBudgetUsd" double precision NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "budgetWarnedAt" TIMESTAMP`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "budgetPausedAt" TIMESTAMP`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "budgetPausedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "budgetWarnedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "weeklyBudgetUsd"`,
    );
  }
}
