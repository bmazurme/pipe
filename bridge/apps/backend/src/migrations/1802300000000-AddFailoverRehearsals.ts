import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddFailoverRehearsals1802300000000 implements MigrationInterface {
  name = 'AddFailoverRehearsals1802300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "failover_rehearsals" ("id" SERIAL NOT NULL, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "userId" integer NOT NULL, "ranAt" TIMESTAMP NOT NULL, "data" jsonb NOT NULL, CONSTRAINT "PK_failover_rehearsals_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_failover_rehearsals_userId_ranAt" ON "failover_rehearsals" ("userId", "ranAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "IDX_failover_rehearsals_userId_ranAt"`,
    );
    await queryRunner.query(`DROP TABLE "failover_rehearsals"`);
  }
}
