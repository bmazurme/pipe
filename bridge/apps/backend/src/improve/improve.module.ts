import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { ContextModule } from '../context/context.module';
import { LoopModule } from '../loop/loop.module';
import { QuestionsModule } from '../questions/questions.module';
import { RouterModule } from '../router/router.module';
import { StorageModule } from '../storage/storage.module';
import { TelegramModule } from '../telegram/telegram.module';
import { UsersModule } from '../users/users.module';
import { WorkerModule } from '../worker/worker.module';
import { Job } from '../worker/entities/job.entity';
import { ImproveOutcome } from './entities/improve-outcome.entity';
import { ImproveRun } from './entities/improve-run.entity';
import { ImproveSchedule } from './entities/improve-schedule.entity';
import { ImproveSettings } from './entities/improve-settings.entity';
import { ImproveAutoStartService } from './improve-auto-start.service';
import { ImproveHandoffService } from './improve-handoff.service';
import { ImproveIssueFilingService } from './improve-issue-filing.service';
import { ImproveKnowledgeService } from './improve-knowledge.service';
import { ImprovePublishService } from './improve-publish.service';
import { ImproveScheduleService } from './improve-schedule.service';
import { ImproveCiService } from './improve-ci.service';
import { ImproveDeclineDigestService } from './improve-decline-digest.service';
import { ImproveWeeklyDigestService } from './improve-weekly-digest.service';
import { ImproveFailureIssuesService } from './improve-failure-issues.service';
import { ImproveBudgetService } from './improve-budget.service';
import { ImproveEscalationService } from './improve-escalation.service';
import { ImproveQualityService } from './improve-quality.service';
import { ImproveController } from './improve.controller';
import { ImproveService } from './improve.service';
import { ChatModule } from '../chat/chat.module';
import { ImproveChatFacts } from './improve-chat-facts';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ImproveRun,
      ImproveSchedule,
      ImproveSettings,
      ImproveOutcome,
      Job,
    ]),
    ChatModule, // the chat's system facts (CORE-SPLIT D2)
    LoopModule,
    StorageModule,
    TelegramModule,
    WorkerModule,
    UsersModule,
    AuthModule,
    ContextModule,
    RouterModule,
    QuestionsModule,
  ],
  controllers: [ImproveController],
  providers: [
    ImproveChatFacts,
    ImproveService,
    ImproveCiService,
    ImproveEscalationService,
    ImproveBudgetService,
    ImproveScheduleService,
    ImproveAutoStartService,
    ImproveIssueFilingService,
    ImprovePublishService,
    ImproveHandoffService,
    ImproveQualityService,
    ImproveDeclineDigestService,
    ImproveWeeklyDigestService,
    ImproveFailureIssuesService,
    ImproveKnowledgeService,
  ],
})
export class ImproveModule {}
