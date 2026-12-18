import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { LeaderModule } from '../leader/leader.module';
import { LoopModule } from '../loop/loop.module';
import { SecretsModule } from '../secrets/secrets.module';
import { TelegramModule } from '../telegram/telegram.module';
import { VectorEvidence } from './entities/vector-evidence.entity';
import { VectorSettings } from './entities/vector-settings.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { VectorSnapshot } from './entities/vector-snapshot.entity';
import { VectorSource } from './entities/vector-source.entity';
import { VectorQuestion } from './entities/vector-question.entity';
import { VectorInterviewService } from './vector-interview.service';
import { VectorProfileLlmService } from './vector-profile-llm.service';
import { VectorProfileService } from './vector-profile.service';
import { VectorService } from './vector.service';

// The owner's skills profile, directions and sprints (VECTOR-PLAN.md). Stage 0: settings, the skills list, /vector… commands. Stage 1: the profile from
// GitHub. Stage 2: the interview in Telegram. No HTTP endpoints yet.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      VectorSettings,
      VectorSource,
      VectorEvidence,
      VectorSkill,
      VectorSnapshot,
      VectorQuestion,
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
  ],
  exports: [VectorService],
})
export class VectorModule {}
