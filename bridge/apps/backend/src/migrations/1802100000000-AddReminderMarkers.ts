import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddReminderMarkers1802100000000 implements MigrationInterface {
  name = 'AddReminderMarkers1802100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "reminder_markers" ("id" SERIAL NOT NULL, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "key" character varying(100) NOT NULL, "at" TIMESTAMP NOT NULL, CONSTRAINT "PK_reminder_markers_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_reminder_markers_key" ON "reminder_markers" ("key")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_reminder_markers_key"`);
    await queryRunner.query(`DROP TABLE "reminder_markers"`);
  }
}
