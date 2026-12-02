import { Module } from '@nestjs/common';

import { ChannelsModule } from '../channels/channels.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { LoopModule } from '../loop/loop.module';
import { WorkerModule } from '../worker/worker.module';
import { FactSourcesService } from './fact-sources.service';
import {
  ChannelsSource,
  ClaudeLimitsSource,
  ClusterStateSource,
  RepoStateSource,
} from './sources';

// A7: what a run is told that the worker cannot read itself. A new source is one class in sources.ts and one line in FactSourcesService.
@Module({
  imports: [ChannelsModule, DashboardModule, LoopModule, WorkerModule],
  providers: [
    FactSourcesService,
    ChannelsSource,
    RepoStateSource,
    ClaudeLimitsSource,
    ClusterStateSource,
  ],
  exports: [FactSourcesService],
})
export class FactsModule {}
