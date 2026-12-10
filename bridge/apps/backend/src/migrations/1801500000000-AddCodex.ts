import { MigrationInterface, QueryRunner } from 'typeorm';

// Codex: OpenAI's Codex CLI on the owner's ChatGPT plan — a model for jobs and chats, and the leased ChatGPT sign-ins it runs on.
export class AddCodex1801500000000 implements MigrationInterface {
  name = 'AddCodex1801500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ALTER TYPE … ADD VALUE is allowed inside a transaction since PostgreSQL 12; the new value just cannot be used before commit.
    await queryRunner.query(
      `ALTER TYPE "public"."jobs_model_enum" ADD VALUE IF NOT EXISTS 'codex'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."chats_model_enum" ADD VALUE IF NOT EXISTS 'codex'`,
    );
    await queryRunner.query(
      `CREATE TABLE "codex_credentials" ("id" SERIAL NOT NULL, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "userId" integer NOT NULL, "name" character varying(255) NOT NULL, "authJson" text NOT NULL, "accountEmail" character varying(255), "plan" character varying(32), "leaseToken" character varying(64), "leaseUntil" TIMESTAMP, "leaseHolder" character varying(64), "lastUsedAt" TIMESTAMP, "authFailedAt" TIMESTAMP, "authFailedReason" character varying(300), CONSTRAINT "PK_codex_credentials_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_codex_credentials_userId" ON "codex_credentials" ("userId")`,
    );
    await queryRunner.query(
      `ALTER TABLE "codex_credentials" ADD CONSTRAINT "FK_codex_credentials_userId" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "codex_credentials"`);
    // A value cannot be dropped from an enum: Codex jobs and chats go, and the types are rebuilt without it.
    await queryRunner.query(`DELETE FROM "jobs" WHERE "model" = 'codex'`);
    await queryRunner.query(`DELETE FROM "chats" WHERE "model" = 'codex'`);
    for (const [table, values] of [
      [
        'jobs',
        "'sonnet', 'opus', 'haiku', 'gpt', 'deepseek', 'qwen', 'custom'",
      ],
      [
        'chats',
        "'sonnet', 'opus', 'haiku', 'gpt', 'deepseek', 'qwen', 'custom'",
      ],
    ]) {
      await queryRunner.query(
        `ALTER TYPE "public"."${table}_model_enum" RENAME TO "${table}_model_enum_old"`,
      );
      await queryRunner.query(
        `CREATE TYPE "public"."${table}_model_enum" AS ENUM(${values})`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" ALTER COLUMN "model" TYPE "public"."${table}_model_enum" USING "model"::"text"::"public"."${table}_model_enum"`,
      );
      await queryRunner.query(`DROP TYPE "public"."${table}_model_enum_old"`);
    }
  }
}
