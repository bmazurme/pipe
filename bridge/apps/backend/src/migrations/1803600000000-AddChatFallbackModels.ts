import { MigrationInterface, QueryRunner } from 'typeorm';

// A chat's chain of spare models, and the spare model a reply was answered by.
export class AddChatFallbackModels1803600000000 implements MigrationInterface {
  name = 'AddChatFallbackModels1803600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chats" ADD "fallbackModels" character varying(16) array`,
    );
    await queryRunner.query(
      `ALTER TABLE "chat_messages" ADD "modelOverride" character varying(16)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chat_messages" DROP COLUMN "modelOverride"`,
    );
    await queryRunner.query(`ALTER TABLE "chats" DROP COLUMN "fallbackModels"`);
  }
}
