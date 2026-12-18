import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector stage 4: weekly sprints — the sprints, their items and the settings that pace them.
export class AddVectorSprints1803000000000 implements MigrationInterface {
  name = 'AddVectorSprints1803000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" ADD "sprintEnabled" boolean NOT NULL DEFAULT true, ADD "sprintWeekday" smallint NOT NULL DEFAULT 1, ADD "sprintHour" smallint NOT NULL DEFAULT 9, ADD "sprintItems" smallint NOT NULL DEFAULT 4`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_sprints" (
        "id" SERIAL NOT NULL,
        "weekKey" character varying(10) NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "sentAt" TIMESTAMP,
        "summarySentAt" TIMESTAMP,
        "targets" jsonb NOT NULL,
        CONSTRAINT "PK_vector_sprints" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_vector_sprints_weekKey" ON "vector_sprints" ("weekKey")`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_sprint_items" (
        "id" SERIAL NOT NULL,
        "sprintId" integer NOT NULL,
        "position" smallint NOT NULL,
        "kind" character varying(10) NOT NULL,
        "source" character varying(10) NOT NULL,
        "ref" character varying(120) NOT NULL,
        "skillId" character varying(48) NOT NULL,
        "title" text NOT NULL,
        "url" text,
        "minutes" smallint NOT NULL,
        "tags" jsonb NOT NULL DEFAULT '[]',
        "author" character varying(100),
        "why" text,
        "feedback" smallint,
        "doneAt" TIMESTAMP,
        CONSTRAINT "PK_vector_sprint_items" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_vector_sprint_items_sprintId" ON "vector_sprint_items" ("sprintId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_vector_sprint_items_sprintId"`);
    await queryRunner.query(`DROP TABLE "vector_sprint_items"`);
    await queryRunner.query(`DROP INDEX "IDX_vector_sprints_weekKey"`);
    await queryRunner.query(`DROP TABLE "vector_sprints"`);
    await queryRunner.query(
      `ALTER TABLE "vector_settings" DROP COLUMN "sprintItems", DROP COLUMN "sprintHour", DROP COLUMN "sprintWeekday", DROP COLUMN "sprintEnabled"`,
    );
  }
}
