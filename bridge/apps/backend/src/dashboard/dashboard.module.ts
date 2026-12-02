import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { BoardsModule } from '../boards/boards.module';
import { DeployRecord } from '../loop/entities/deploy-record.entity';
import { BackupStatusService } from './backup-status.service';
import { DashboardController } from './dashboard.controller';
import { SystemSettings } from './entities/system-settings.entity';
import { DeploysService } from './deploys.service';
import { GithubConnectionService } from './github-connection.service';
import { NodesService } from './nodes.service';

@Module({
  imports: [
    AuthModule,
    BoardsModule,
    TypeOrmModule.forFeature([SystemSettings, DeployRecord]),
  ],
  controllers: [DashboardController],
  providers: [
    NodesService,
    BackupStatusService,
    GithubConnectionService,
    DeploysService,
  ],
  // A7: the facts a run is given about the cluster read the same services the dashboard does.
  exports: [NodesService, BackupStatusService, DeploysService],
})
export class DashboardModule {}
