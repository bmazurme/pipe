import { MigrationInterface, QueryRunner } from 'typeorm';

// The Vector module (stage 0): its settings, one row.
export class AddVectorSettings1802500000000 implements MigrationInterface {
  name = 'AddVectorSettings1802500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "vector_settings" (
        "id" integer NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "chatId" character varying(32),
        "chatTitle" character varying(255),
        "models" jsonb NOT NULL,
        "timezone" character varying(64) NOT NULL DEFAULT 'Europe/Moscow',
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_vector_settings" PRIMARY KEY ("id")
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "vector_settings"`);
  }
}
