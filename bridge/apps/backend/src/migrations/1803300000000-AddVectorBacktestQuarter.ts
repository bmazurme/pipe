import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector: the quarter whose backtest report was already sent (`2027-Q1`), so a restart or a new leader does not send it twice.
export class AddVectorBacktestQuarter1803300000000 implements MigrationInterface {
  name = 'AddVectorBacktestQuarter1803300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" ADD "lastBacktestQuarter" character varying(8)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" DROP COLUMN "lastBacktestQuarter"`,
    );
  }
}
