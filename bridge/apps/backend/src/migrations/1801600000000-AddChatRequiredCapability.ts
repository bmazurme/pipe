import { MigrationInterface, QueryRunner } from 'typeorm';

// A chat can need a worker capability too (e.g. 'fusion', for a live Fusion 360 conversation through its MCP tools) — the same idea
// Worker jobs already have (jobs.requiredCapability), now on chats.
export class AddChatRequiredCapability1801600000000 implements MigrationInterface {
  name = 'AddChatRequiredCapability1801600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chats" ADD "requiredCapability" character varying(32)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chats" DROP COLUMN "requiredCapability"`,
    );
  }
}
