import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector: new repositories are private by default, and a fresh install starts with the owner's GitHub account (the row, if it exists already, is filled in only when it has none).
export class AddVectorPrivateRepos1802700000000 implements MigrationInterface {
  name = 'AddVectorPrivateRepos1802700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" ADD "newReposPrivate" boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `UPDATE "vector_settings" SET "githubLogins" = '["ntlstl"]'::jsonb WHERE "githubLogins" = '[]'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" DROP COLUMN "newReposPrivate"`,
    );
  }
}
