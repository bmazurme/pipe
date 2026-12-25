import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { TelegramModule } from '../telegram/telegram.module';
import { BoardsAgentController, BoardsController } from './boards.controller';
import { BoardMetricsService } from './board-metrics.service';
import { DriftService } from './drift.service';
import { WorkerAutoUpdateService } from './worker-auto-update.service';
import { ScriptsAutoUpdateService } from './scripts-auto-update.service';
import { BoardAutoUpdateSettings } from './entities/board-auto-update-settings.entity';
import { Job } from '../worker/entities/job.entity';
import { Worker } from '../worker/entities/worker.entity';
import { BoardsService } from './boards.service';
import { NasService } from './nas.service';
import { RestoreDrillService } from './restore-drill.service';
import { RehearsalService } from './rehearsal.service';
import { CloudService } from './cloud.service';
import { UpsService } from './ups.service';
import { RouterService } from './router.service';
import { BoardReport } from './entities/board-report.entity';
import { BoardMetric } from './entities/board-metric.entity';
import { NasReport } from './entities/nas-report.entity';
import { RestoreDrill } from './entities/restore-drill.entity';
import { FailoverRehearsal } from './entities/failover-rehearsal.entity';
import { CloudReport } from './entities/cloud-report.entity';
import { UpsReport } from './entities/ups-report.entity';
import { RouterReport } from './entities/router-report.entity';
import { RouterReboot } from './entities/router-reboot.entity';
import { ScriptUpdate } from './entities/script-update.entity';
import { ChatModule } from '../chat/chat.module';
import { BoardsChatFacts } from './boards-chat-facts';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      BoardReport,
      ScriptUpdate,
      NasReport,
      RestoreDrill,
      FailoverRehearsal,
      CloudReport,
      UpsReport,
      RouterReport,
      RouterReboot,
      BoardMetric,
      Worker,
      BoardAutoUpdateSettings,
      Job,
    ]),
    ChatModule, // the chat's system facts (CORE-SPLIT D2)
    AuthModule,
    TelegramModule,
  ],
  controllers: [BoardsAgentController, BoardsController],
  providers: [
    BoardsChatFacts,
    BoardsService,
    NasService,
    RestoreDrillService,
    RehearsalService,
    CloudService,
    UpsService,
    RouterService,
    BoardMetricsService,
    DriftService,
    WorkerAutoUpdateService,
    ScriptsAutoUpdateService,
  ],
  exports: [
    BoardsService,
    NasService,
    RestoreDrillService,
    RehearsalService,
    CloudService,
    UpsService,
    RouterService,
    BoardMetricsService,
    // A11: chat reads the drift view to answer «what is broken».
    DriftService,
  ],
})
export class BoardsModule {}
