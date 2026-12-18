import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector: the directions the owner marked as interesting, and when they were asked.
export class AddVectorInterests1803100000000 implements MigrationInterface {
  name = 'AddVectorInterests1803100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" ADD "interests" jsonb NOT NULL DEFAULT '[]', ADD "interestsAskedAt" TIMESTAMP`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vector_settings" DROP COLUMN "interestsAskedAt", DROP COLUMN "interests"`,
    );
  }
}
