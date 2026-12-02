import { MigrationInterface, QueryRunner } from 'typeorm';

// R8: the term of the leader site (one row), see leader/.
export class AddSiteLeader1801000000000 implements MigrationInterface {
  name = 'AddSiteLeader1801000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "site_leader" ("id" integer NOT NULL, "epoch" integer NOT NULL DEFAULT '1', "site" character varying(16) NOT NULL, "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_site_leader" PRIMARY KEY ("id"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "site_leader"`);
  }
}
