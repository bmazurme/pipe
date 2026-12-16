import { MigrationInterface, QueryRunner } from 'typeorm';

// A5: why a pull request was closed without a merge (the owner's one click), and the week the «what you do not accept» message last went out.
export class AddImproveCloseReason1800900000000 implements MigrationInterface {
  name = 'AddImproveCloseReason1800900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_outcomes" ADD "closeReason" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_settings" ADD "lastDeclineDigestWeek" character varying(10)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "improve_settings" DROP COLUMN "lastDeclineDigestWeek"`,
    );
    await queryRunner.query(
      `ALTER TABLE "improve_outcomes" DROP COLUMN "closeReason"`,
    );
  }
}
