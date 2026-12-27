import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { InboxModule } from '../inbox/inbox.module';
import { LeaderModule } from '../leader/leader.module';
import { LoopModule } from '../loop/loop.module';
import { TelegramModule } from '../telegram/telegram.module';
import { IncomeAsset } from './entities/income-asset.entity';
import { IncomeGrant } from './entities/income-grant.entity';
import { IncomeMarketJob } from './entities/income-market-job.entity';
import { IncomeSource } from './entities/income-source.entity';
import { IncomeIdea } from './entities/income-idea.entity';
import { IncomeLlmUsage } from './entities/income-llm-usage.entity';
import { IncomeTelegramMessage } from './entities/income-telegram-message.entity';
import { IncomeDictionaryEntry } from './entities/income-dictionary-entry.entity';
import { IncomeNote } from './entities/income-note.entity';
import { IncomeSettings } from './entities/income-settings.entity';
import { IncomeController } from './income.controller';
import { IncomeAssetsService } from './income-assets.service';
import { IncomeGrantsService } from './income-grants.service';
import { IncomeIntegrationsService } from './income-integrations.service';
import { IncomeMarketService } from './income-market.service';
import { IncomeIdeasService } from './income-ideas.service';
import { IncomeLlmService } from './income-llm.service';
import { IncomeTelegramService } from './income-telegram.service';
import { IncomeProfileService } from './income-profile.service';
import { IncomeService } from './income.service';
import { IncomeProfileSources } from './profile-sources';

// Income (INCOME-PLAN.md): ways to earn that fit the owner's profile — startup ideas and selling what he already has first, market dynamics and grants
// as data. A satellite: it imports only the core; the one thing it exports is the registry of profile sources, which a module with a profile (Vector) fills. Stage 1: settings, the module's own dictionary (everything sent to a model
// is anonymised by it), the owner's notes (the module's context) and the page. No model is asked yet. Stage 2: the profile from the registered sources (a pool, the owner's own text last) and the catalog of assets. Stage 3: startup ideas — the first questions to a model, all through IncomeLlmService (dictionary, weekly budget, pool of models). Stage 4: Telegram — ideas with buttons, Replies as comments and rules, /income… commands. Stage 5: grants — collected from NLnet, NGI and ФАСИЕ and handed over, no model. Stage 6: the market — job boards as data only (terms and their trend), into the ideas and a weekly message. Stage 7: an Inbox source and a chat topic, registered in their registries.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      IncomeSettings,
      IncomeDictionaryEntry,
      IncomeNote,
      IncomeAsset,
      IncomeIdea,
      IncomeLlmUsage,
      IncomeTelegramMessage,
      IncomeGrant,
      IncomeSource,
      IncomeMarketJob,
    ]),
    AuthModule,
    ChatModule,
    // The Inbox owns its registry of sources; Income registers there (the Inbox imports nothing of Income).
    InboxModule,
    LeaderModule,
    // loop owns the registries of commands, buttons and replies (a satellite registers there; loop imports no satellite).
    LoopModule,
    TelegramModule,
  ],
  controllers: [IncomeController],
  providers: [
    IncomeService,
    IncomeProfileSources,
    IncomeProfileService,
    IncomeAssetsService,
    IncomeLlmService,
    IncomeIdeasService,
    IncomeTelegramService,
    IncomeGrantsService,
    IncomeMarketService,
    IncomeIntegrationsService,
  ],
  // Only the registry: a module with a profile registers itself in it (Vector does). Nothing else of Income is reachable from outside.
  exports: [IncomeProfileSources],
})
export class IncomeModule {}
