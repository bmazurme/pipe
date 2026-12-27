import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { LabModule } from '../lab/lab.module';
import { LeaderModule } from '../leader/leader.module';
import { LoopModule } from '../loop/loop.module';
import { SecretsModule } from '../secrets/secrets.module';
import { TelegramModule } from '../telegram/telegram.module';
import { HabrArticle } from '../habr/entities/habr-article.entity';
import { IncomeModule } from '../income/income.module';
import { VectorEvidence } from './entities/vector-evidence.entity';
import { VectorForecast } from './entities/vector-forecast.entity';
import { VectorRepoProposal } from './entities/vector-repo-proposal.entity';
import { VectorSprintItem } from './entities/vector-sprint-item.entity';
import { VectorSprint } from './entities/vector-sprint.entity';
import { VectorSettings } from './entities/vector-settings.entity';
import { VectorSignal } from './entities/vector-signal.entity';
import { VectorSkillOverride } from './entities/vector-skill-override.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { VectorSnapshot } from './entities/vector-snapshot.entity';
import { VectorSource } from './entities/vector-source.entity';
import { VectorQuestion } from './entities/vector-question.entity';
import { VectorForecastLlmService } from './vector-forecast-llm.service';
import { VectorForecastService } from './vector-forecast.service';
import { VectorInterviewService } from './vector-interview.service';
import { VectorRepoService } from './vector-repo.service';
import { VectorSprintService } from './vector-sprint.service';
import { VectorProfileLlmService } from './vector-profile-llm.service';
import { VectorProfileService } from './vector-profile.service';
import { VectorBacktestService } from './vector-backtest.service';
import { VectorController } from './vector.controller';
import { VectorDataService } from './vector-data.service';
import { VectorManualService } from './vector-manual.service';
import { VectorOverviewService } from './vector-overview.service';
import { VectorUploadService } from './vector-upload.service';
import { VectorService } from './vector.service';
import { VectorIncomeProfile } from './vector-income-profile';

// The owner's skills profile, directions and sprints (VECTOR-PLAN.md). Stage 0: settings, the skills list, /vector… commands. Stage 1: the profile from
// GitHub. Stage 2: the interview in Telegram. Stage 3: directions for 1/2/3 years. Stage 4: weekly sprints. Stage 5: practice repositories. Stage 6: uploads (CV, LinkedIn), the page's API (owner-only, step-up on export and forget), the quarterly backtest. Stage 7: the owner's manual level of a skill and the settings on the page. Also a profile source for Income (registered in its registry, VectorIncomeProfile).
@Module({
  controllers: [VectorController],
  imports: [
    TypeOrmModule.forFeature([
      VectorSettings,
      VectorSource,
      VectorEvidence,
      VectorSkill,
      VectorSkillOverride,
      VectorSnapshot,
      VectorQuestion,
      VectorSignal,
      VectorForecast,
      HabrArticle,
      VectorSprint,
      VectorSprintItem,
      VectorRepoProposal,
    ]),
    TelegramModule,
    LoopModule,
    IncomeModule,
    LeaderModule,
    AuthModule,
    ChatModule,
    SecretsModule,
    LabModule,
  ],
  providers: [
    VectorService,
    VectorProfileService,
    VectorProfileLlmService,
    VectorInterviewService,
    VectorForecastLlmService,
    VectorForecastService,
    VectorSprintService,
    VectorRepoService,
    VectorUploadService,
    VectorBacktestService,
    VectorOverviewService,
    VectorDataService,
    VectorManualService,
    VectorIncomeProfile,
  ],
  exports: [VectorService],
})
export class VectorModule {}
