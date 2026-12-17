import { MigrationInterface, QueryRunner } from 'typeorm';

// The Monday of the week the «итоги недели» message of Improve last went out (so it is sent once a week).
export class AddImproveWeeklyDigest1801900000000 implements MigrationInterface {
  name = 'AddImproveWeeklyDigest1801900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "lastWeeklyDigestWeek" character varying(10)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "lastWeeklyDigestWeek"`,
    );
  }
}
