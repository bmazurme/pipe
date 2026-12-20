import { MigrationInterface, QueryRunner } from 'typeorm';

// Vector: the owner's manual correction of a skill's level (stage 7).
export class AddVectorSkillOverrides1803400000000 implements MigrationInterface {
  name = 'AddVectorSkillOverrides1803400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "vector_skill_overrides" ("skillId" character varying(48) NOT NULL, "level" smallint NOT NULL, "note" text, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_vector_skill_overrides" PRIMARY KEY ("skillId"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "vector_skill_overrides"`);
  }
}
