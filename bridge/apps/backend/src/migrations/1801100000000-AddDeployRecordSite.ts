import { MigrationInterface, QueryRunner } from 'typeorm';

// Which site ran a release (`pi` home boards, `vm` cloud) on the «Releases» tile. Every report so far came from the home boards, hence the default;
// the uniqueness becomes (commit, result, site), because both sites run the same release.
export class AddDeployRecordSite1801100000000 implements MigrationInterface {
  name = 'AddDeployRecordSite1801100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "deploy_records" ADD "site" character varying(16) NOT NULL DEFAULT 'pi'`,
    );
    await queryRunner.query(`DROP INDEX "IDX_deploy_records_sha_result"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_deploy_records_sha_result_site" ON "deploy_records" ("sha", "result", "site")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_deploy_records_sha_result_site"`);
    // Two sites may have reported the same commit and result: keep the oldest row of each pair before the narrower index is rebuilt.
    await queryRunner.query(
      `DELETE FROM "deploy_records" a USING "deploy_records" b WHERE a."sha" = b."sha" AND a."result" = b."result" AND a."id" > b."id"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_deploy_records_sha_result" ON "deploy_records" ("sha", "result")`,
    );
    await queryRunner.query(`ALTER TABLE "deploy_records" DROP COLUMN "site"`);
  }
}
