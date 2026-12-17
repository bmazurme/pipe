import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { BoardsModule } from '../boards/boards.module';
import { CloudReport } from '../boards/entities/cloud-report.entity';
import { ReminderMarker } from '../reports-release/entities/reminder-marker.entity';
import { TelegramModule } from '../telegram/telegram.module';
import { VpnConnection } from '../vpn/entities/vpn-connection.entity';
import { ClaudeCredential } from '../worker/entities/claude-credential.entity';
import { CodexCredential } from '../worker/entities/codex-credential.entity';
import { ProviderCredential } from '../worker/entities/provider-credential.entity';
import { Worker } from '../worker/entities/worker.entity';
import { PoolAuditService } from './pool-audit.service';
import { PoolsController } from './pools.controller';

@Module({
  imports: [
    AuthModule,
    BoardsModule,
    TelegramModule,
    TypeOrmModule.forFeature([
      ClaudeCredential,
      CodexCredential,
      ProviderCredential,
      Worker,
      VpnConnection,
      CloudReport,
      ReminderMarker,
    ]),
  ],
  controllers: [PoolsController],
  providers: [PoolAuditService],
})
export class PoolsModule {}
