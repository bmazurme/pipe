import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector, stage 5: the repositories proposed for practice projects and what became of them.
export class AddVectorRepoProposals1803200000000 implements MigrationInterface {
  name = 'AddVectorRepoProposals1803200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "vector_repo_proposals" ("id" SERIAL NOT NULL, "sprintItemId" integer, "skillId" character varying(48) NOT NULL, "name" character varying(100) NOT NULL, "description" character varying(200) NOT NULL, "status" character varying(10) NOT NULL DEFAULT 'proposed', "method" character varying(10), "repoFullName" character varying(140), "url" text, "isPrivate" boolean NOT NULL DEFAULT true, "labProjectId" integer, "labRunId" integer, "error" text, "confirmedAt" TIMESTAMP, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_vector_repo_proposals" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_vector_repo_proposals_sprintItemId" ON "vector_repo_proposals" ("sprintItemId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "IDX_vector_repo_proposals_sprintItemId"`,
    );
    await queryRunner.query(`DROP TABLE "vector_repo_proposals"`);
  }
}
