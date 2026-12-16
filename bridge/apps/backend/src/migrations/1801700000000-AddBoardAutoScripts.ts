import { MigrationInterface, QueryRunner } from 'typeorm';

// A separate switch for updating the boards' scripts by themselves (the «Обновить» decision), beside the existing one for the workers; off by default.
export class AddBoardAutoScripts1801700000000 implements MigrationInterface {
  name = 'AddBoardAutoScripts1801700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "board_auto_update_settings" ADD "scripts" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "board_auto_update_settings" DROP COLUMN "scripts"`,
    );
  }
}
