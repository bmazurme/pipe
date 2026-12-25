import { MigrationInterface, QueryRunner } from 'typeorm';

// Since when a VPN connection's links cannot be read, and whether the owner was told (StandbyUnreadableAlertsService).
export class AddVpnConnectionUnreadable1804000000000 implements MigrationInterface {
  name = 'AddVpnConnectionUnreadable1804000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vpn_connections" ADD "unreadableSince" TIMESTAMP`,
    );
    await queryRunner.query(
      `ALTER TABLE "vpn_connections" ADD "unreadableAlertedAt" TIMESTAMP`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "vpn_connections" DROP COLUMN "unreadableAlertedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "vpn_connections" DROP COLUMN "unreadableSince"`,
    );
  }
}
