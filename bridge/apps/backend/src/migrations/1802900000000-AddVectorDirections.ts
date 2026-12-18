import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector stage 3: demand readings, forecast runs and the two marks that pace them.
export class AddVectorDirections1802900000000 implements MigrationInterface {
  name = 'AddVectorDirections1802900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" ADD "lastSignalsAt" TIMESTAMP, ADD "lastForecastAt" TIMESTAMP`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_signals" (
        "id" SERIAL NOT NULL,
        "directionId" character varying(32) NOT NULL,
        "source" character varying(24) NOT NULL,
        "value" integer NOT NULL,
        "observedAt" TIMESTAMP NOT NULL,
        CONSTRAINT "PK_vector_signals" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_vector_signals_source_observedAt" ON "vector_signals" ("source", "observedAt")`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_forecasts" (
        "id" SERIAL NOT NULL,
        "runAt" TIMESTAMP NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "snapshotId" integer,
        "directionsVersion" integer NOT NULL,
        "horizon" smallint NOT NULL,
        "rank" smallint NOT NULL,
        "directionId" character varying(32) NOT NULL,
        "fit" real NOT NULL,
        "coverage" real NOT NULL,
        "demand" real,
        "momentum" real,
        "score" real NOT NULL,
        "probability" real,
        "method" character varying(32) NOT NULL,
        "scenario" text,
        CONSTRAINT "PK_vector_forecasts" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_vector_forecasts_runAt" ON "vector_forecasts" ("runAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_vector_forecasts_runAt"`);
    await queryRunner.query(`DROP TABLE "vector_forecasts"`);
    await queryRunner.query(
      `DROP INDEX "IDX_vector_signals_source_observedAt"`,
    );
    await queryRunner.query(`DROP TABLE "vector_signals"`);
    await queryRunner.query(
      `ALTER TABLE "vector_settings" DROP COLUMN "lastForecastAt", DROP COLUMN "lastSignalsAt"`,
    );
  }
}
