import { MigrationInterface, QueryRunner } from 'typeorm';

// `gpt` leaves the Vector module's default model pool (it runs on Codex: the owner's ChatGPT plan, one leased sign-in per run). The settings row
// already exists, so the new default alone would change nothing: the stored pool is changed too — but ONLY when it is still exactly the old
// default, i.e. the owner never chose models by hand. A pool the owner set is left alone.
export class VectorModelsWithoutGpt1803800000000 implements MigrationInterface {
  name = 'VectorModelsWithoutGpt1803800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "vector_settings" SET "models" = '["haiku","deepseek","qwen"]'::jsonb WHERE "models" = '["haiku","deepseek","qwen","gpt"]'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "vector_settings" SET "models" = '["haiku","deepseek","qwen","gpt"]'::jsonb WHERE "models" = '["haiku","deepseek","qwen"]'::jsonb`,
    );
  }
}
