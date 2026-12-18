import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddProviderKeyProbes1802400000000 implements MigrationInterface {
  name = 'AddProviderKeyProbes1802400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "provider_credentials" ADD "probedAt" TIMESTAMP, ADD "probeClaimedAt" TIMESTAMP, ADD "probeStatus" character varying(12), ADD "probeNote" character varying(200)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "provider_credentials" DROP COLUMN "probeNote", DROP COLUMN "probeStatus", DROP COLUMN "probeClaimedAt", DROP COLUMN "probedAt"`,
    );
  }
}
