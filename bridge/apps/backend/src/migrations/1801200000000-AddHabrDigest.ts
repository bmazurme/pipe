import { MigrationInterface, QueryRunner } from 'typeorm';

// The Habr digest (module `habr`): its settings (one row) and the articles it has seen.
export class AddHabrDigest1801200000000 implements MigrationInterface {
  name = 'AddHabrDigest1801200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "habr_settings" (
        "id" integer NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "chatId" character varying(32),
        "chatTitle" character varying(255),
        "digestHour" smallint NOT NULL DEFAULT 9,
        "timezone" character varying(64) NOT NULL DEFAULT 'Europe/Moscow',
        "digestSize" smallint NOT NULL DEFAULT 5,
        "topics" jsonb NOT NULL,
        "stopWords" jsonb NOT NULL,
        "lastDigestDate" character varying(10),
        "lastDigestAt" TIMESTAMP,
        "lastFetchAt" TIMESTAMP,
        "lastError" text,
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_habr_settings" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE TABLE "habr_articles" (
        "id" integer NOT NULL,
        "title" text NOT NULL,
        "link" character varying(200) NOT NULL,
        "author" character varying(100),
        "tags" jsonb NOT NULL,
        "preview" text NOT NULL,
        "publishedAt" TIMESTAMP NOT NULL,
        "sources" jsonb NOT NULL,
        "status" character varying(8) NOT NULL DEFAULT 'new',
        "firstSeenAt" TIMESTAMP NOT NULL,
        "sentAt" TIMESTAMP,
        "score" real,
        CONSTRAINT "PK_habr_articles" PRIMARY KEY ("id")
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_habr_articles_status" ON "habr_articles" ("status")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_habr_articles_status"`);
    await queryRunner.query(`DROP TABLE "habr_articles"`);
    await queryRunner.query(`DROP TABLE "habr_settings"`);
  }
}
