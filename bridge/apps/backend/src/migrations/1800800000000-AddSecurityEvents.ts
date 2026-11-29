import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSecurityEvents1800800000000 implements MigrationInterface {
  name = 'AddSecurityEvents1800800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "security_events" (
        "id" SERIAL NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "userId" integer,
        "kind" character varying(32) NOT NULL,
        "severity" character varying(8) NOT NULL,
        "ip" character varying(64),
        "userAgent" character varying(255),
        "subject" character varying(160),
        "detail" character varying(300),
        "notified" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_security_events_id" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_security_events_createdAt" ON "security_events" ("createdAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_security_events_kind_createdAt" ON "security_events" ("kind", "createdAt")`,
    );
    await queryRunner.query(
      `ALTER TABLE "api_keys" ADD "seenIps" jsonb NOT NULL DEFAULT '[]'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "api_keys" DROP COLUMN "seenIps"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_security_events_kind_createdAt"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_security_events_createdAt"`,
    );
    await queryRunner.query(`DROP TABLE "security_events"`);
  }
}
