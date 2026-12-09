import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { LeaderModule } from '../leader/leader.module';
import { LoopModule } from '../loop/loop.module';
import { TelegramModule } from '../telegram/telegram.module';
import { HabrArticle } from './entities/habr-article.entity';
import { HabrSettings } from './entities/habr-settings.entity';
import { HabrService } from './habr.service';

// A personal digest of Habr articles, sent to Telegram every morning. No HTTP endpoints: it is driven by timers and by the owner's /habr… commands.
@Module({
  imports: [
    TypeOrmModule.forFeature([HabrSettings, HabrArticle]),
    TelegramModule,
    LoopModule,
    LeaderModule,
  ],
  providers: [HabrService],
  exports: [HabrService],
})
export class HabrModule {}
