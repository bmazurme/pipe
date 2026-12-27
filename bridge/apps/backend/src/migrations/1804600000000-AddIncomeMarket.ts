import { MigrationInterface, QueryRunner } from 'typeorm';

// Income, stage 6: the postings of the job boards as market data (id, terms, worldwide — no text), and the date of the weekly market message.
export class AddIncomeMarket1804600000000 implements MigrationInterface {
  name = 'AddIncomeMarket1804600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "income_market_jobs" (
        "source" character varying(16) NOT NULL,
        "jobId" character varying(300) NOT NULL,
        "firstSeenAt" TIMESTAMP NOT NULL,
        "terms" jsonb NOT NULL,
        "worldwide" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_income_market_jobs" PRIMARY KEY ("source", "jobId")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_income_market_jobs_seen" ON "income_market_jobs" ("firstSeenAt")`,
    );
    await queryRunner.query(
      `ALTER TABLE "income_settings" ADD "lastMarketDate" character varying(10)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "income_settings" DROP COLUMN "lastMarketDate"`,
    );
    await queryRunner.query(`DROP INDEX "IDX_income_market_jobs_seen"`);
    await queryRunner.query(`DROP TABLE "income_market_jobs"`);
  }
}
