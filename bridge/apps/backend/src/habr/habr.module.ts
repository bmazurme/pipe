import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { LeaderModule } from '../leader/leader.module';
import { LoopModule } from '../loop/loop.module';
import { TelegramModule } from '../telegram/telegram.module';
import { HabrArticle } from './entities/habr-article.entity';
import { HabrSettings } from './entities/habr-settings.entity';
import { HabrLlmService } from './habr-llm.service';
import { HabrService } from './habr.service';

// A personal digest of Habr articles, sent to Telegram every morning. No HTTP endpoints: it is driven by timers and by the owner's /habr… commands.
@Module({
  imports: [
    TypeOrmModule.forFeature([HabrSettings, HabrArticle]),
    TelegramModule,
    LoopModule,
    LeaderModule,
    AuthModule,
    ChatModule,
  ],
  providers: [HabrService, HabrLlmService],
  exports: [HabrService],
})
export class HabrModule {}
