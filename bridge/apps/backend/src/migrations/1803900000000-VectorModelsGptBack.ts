import { MigrationInterface, QueryRunner } from 'typeorm';

// Undoes VectorModelsWithoutGpt1803800000000: `gpt` goes back to the end of the Vector module's default pool — a pool always keeps a choice
// (CLAUDE.md, requirement 1; the owner, 2026-12-25). Same rule as the migration it undoes: the stored pool is changed only when it is exactly
// what that migration left (the old default without `gpt`); a pool the owner chose by hand is left alone.
export class VectorModelsGptBack1803900000000 implements MigrationInterface {
  name = 'VectorModelsGptBack1803900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "vector_settings" SET "models" = '["haiku","deepseek","qwen","gpt"]'::jsonb WHERE "models" = '["haiku","deepseek","qwen"]'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "vector_settings" SET "models" = '["haiku","deepseek","qwen"]'::jsonb WHERE "models" = '["haiku","deepseek","qwen","gpt"]'::jsonb`,
    );
  }
}
