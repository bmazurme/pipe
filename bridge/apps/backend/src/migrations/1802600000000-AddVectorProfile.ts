import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector stage 1: the profile built from GitHub — sources, evidence, skills, snapshots, and the settings they need.
export class AddVectorProfile1802600000000 implements MigrationInterface {
  name = 'AddVectorProfile1802600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" ADD "githubLogins" jsonb NOT NULL DEFAULT '[]', ADD "llmEnabled" boolean NOT NULL DEFAULT true, ADD "lastSyncAt" TIMESTAMP`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_sources" (
        "key" character varying(80) NOT NULL,
        "type" character varying(16) NOT NULL,
        "lastSyncAt" TIMESTAMP,
        "lastOkAt" TIMESTAMP,
        "lastError" text,
        "items" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_vector_sources" PRIMARY KEY ("key")
      )`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_evidence" (
        "id" SERIAL NOT NULL,
        "sourceKey" character varying(80) NOT NULL,
        "ref" character varying(200) NOT NULL,
        "skillId" character varying(48) NOT NULL,
        "weight" real NOT NULL,
        "text" text NOT NULL,
        "observedAt" TIMESTAMP NOT NULL,
        "hash" character varying(64) NOT NULL,
        CONSTRAINT "PK_vector_evidence" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_vector_evidence_sourceKey" ON "vector_evidence" ("sourceKey")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_vector_evidence_source_ref_skill" ON "vector_evidence" ("sourceKey", "ref", "skillId")`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_skills" (
        "skillId" character varying(48) NOT NULL,
        "level" smallint NOT NULL,
        "confidence" real NOT NULL,
        "evidenceCount" integer NOT NULL,
        "lastEvidenceAt" TIMESTAMP,
        "method" character varying(32) NOT NULL,
        "note" text,
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_vector_skills" PRIMARY KEY ("skillId")
      )`,
    );
    await queryRunner.query(
      `CREATE TABLE "vector_snapshots" (
        "id" SERIAL NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "taxonomyVersion" integer NOT NULL,
        "method" character varying(32) NOT NULL,
        "evidenceHash" character varying(64) NOT NULL,
        "skills" jsonb NOT NULL,
        CONSTRAINT "PK_vector_snapshots" PRIMARY KEY ("id")
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "vector_snapshots"`);
    await queryRunner.query(`DROP TABLE "vector_skills"`);
    await queryRunner.query(
      `DROP INDEX "IDX_vector_evidence_source_ref_skill"`,
    );
    await queryRunner.query(`DROP INDEX "IDX_vector_evidence_sourceKey"`);
    await queryRunner.query(`DROP TABLE "vector_evidence"`);
    await queryRunner.query(`DROP TABLE "vector_sources"`);
    await queryRunner.query(
      `ALTER TABLE "vector_settings" DROP COLUMN "lastSyncAt", DROP COLUMN "llmEnabled", DROP COLUMN "githubLogins"`,
    );
  }
}
