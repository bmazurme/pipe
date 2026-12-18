import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { LeaderModule } from '../leader/leader.module';
import { LoopModule } from '../loop/loop.module';
import { SecretsModule } from '../secrets/secrets.module';
import { TelegramModule } from '../telegram/telegram.module';
import { HabrArticle } from '../habr/entities/habr-article.entity';
import { VectorEvidence } from './entities/vector-evidence.entity';
import { VectorForecast } from './entities/vector-forecast.entity';
import { VectorSprintItem } from './entities/vector-sprint-item.entity';
import { VectorSprint } from './entities/vector-sprint.entity';
import { VectorSettings } from './entities/vector-settings.entity';
import { VectorSignal } from './entities/vector-signal.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { VectorSnapshot } from './entities/vector-snapshot.entity';
import { VectorSource } from './entities/vector-source.entity';
import { VectorQuestion } from './entities/vector-question.entity';
import { VectorForecastLlmService } from './vector-forecast-llm.service';
import { VectorForecastService } from './vector-forecast.service';
import { VectorInterviewService } from './vector-interview.service';
import { VectorSprintService } from './vector-sprint.service';
import { VectorProfileLlmService } from './vector-profile-llm.service';
import { VectorProfileService } from './vector-profile.service';
import { VectorService } from './vector.service';

// The owner's skills profile, directions and sprints (VECTOR-PLAN.md). Stage 0: settings, the skills list, /vector… commands. Stage 1: the profile from
// GitHub. Stage 2: the interview in Telegram. Stage 3: directions for 1/2/3 years. Stage 4: weekly sprints. No HTTP endpoints yet.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      VectorSettings,
      VectorSource,
      VectorEvidence,
      VectorSkill,
      VectorSnapshot,
      VectorQuestion,
      VectorSignal,
      VectorForecast,
      HabrArticle,
      VectorSprint,
      VectorSprintItem,
    ]),
    TelegramModule,
    LoopModule,
    LeaderModule,
    AuthModule,
    ChatModule,
    SecretsModule,
  ],
  providers: [
    VectorService,
    VectorProfileService,
    VectorProfileLlmService,
    VectorInterviewService,
    VectorForecastLlmService,
    VectorForecastService,
    VectorSprintService,
  ],
  exports: [VectorService],
})
export class VectorModule {}
