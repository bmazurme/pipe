import { MigrationInterface, QueryRunner } from 'typeorm';

// Income, stage 4: the module's messages in the owner's Telegram chat, so a Reply to them can be routed (a comment on an idea, a rule for the module).
export class AddIncomeTelegramMessages1804400000000 implements MigrationInterface {
  name = 'AddIncomeTelegramMessages1804400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "income_telegram_messages" (
        "messageId" bigint NOT NULL,
        "kind" character varying(16) NOT NULL,
        "ideaId" integer,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_income_telegram_messages" PRIMARY KEY ("messageId")
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "income_telegram_messages"`);
  }
}
