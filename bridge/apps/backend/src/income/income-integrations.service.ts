import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { DeploymentAccessService } from '../auth/deployment-access';
import {
  SystemFactsSources,
  type TopicFactsSource,
} from '../chat/system-facts-sources';
import { type InboxSource, InboxSources } from '../inbox/inbox-sources';
import { IncomeGrant } from './entities/income-grant.entity';
import { IncomeIdea } from './entities/income-idea.entity';
import { IncomeSource } from './entities/income-source.entity';
import { GRANT_SOURCES } from './grants/grant-sources';
import { INCOME_TOPIC, chatFacts, inboxEntries } from './income-integrations';
import { IncomeLlmService } from './income-llm.service';
import { IncomeMarketService } from './income-market.service';
import { IncomeService } from './income.service';
import { MARKET_SOURCES } from './market/market-sources';

const NAMES = new Map<string, string>([
  ...GRANT_SOURCES.map((s): [string, string] => [s.key, s.name]),
  ...MARKET_SOURCES.map((s): [string, string] => [`market:${s.key}`, s.name]),
]);

// Income outside its page (INCOME-PLAN.md, stage 7). The Inbox and the chat own the interfaces and import nothing of Income; Income registers:
//  - an Inbox source: new ideas waiting for 👍/👎, open grants with a deadline in two weeks, sources silent for two days, an exhausted budget;
//  - a chat topic: a message about income/grants/ideas/the job market gets the module's facts — through the module's dictionary first (the owner's
//    rule: whatever leaves the module for a model is anonymised); facts in which a dictionary word survived are withheld, and that is said.
// Both answer for the owner only (the module is owner-only).
@Injectable()
export class IncomeIntegrationsService implements InboxSource, OnModuleInit {
  readonly name = 'income';

  constructor(
    private readonly income: IncomeService,
    private readonly llm: IncomeLlmService,
    private readonly market: IncomeMarketService,
    private readonly access: DeploymentAccessService,
    @InjectRepository(IncomeIdea)
    private readonly ideas: Repository<IncomeIdea>,
    @InjectRepository(IncomeGrant)
    private readonly grants: Repository<IncomeGrant>,
    @InjectRepository(IncomeSource)
    private readonly sources: Repository<IncomeSource>,
    @Optional() private readonly inbox?: InboxSources,
    @Optional() private readonly facts?: SystemFactsSources,
  ) {}

  onModuleInit(): void {
    this.inbox?.register(this);
    this.facts?.registerTopic(this.topic);
  }

  async items(userId: number, now: Date) {
    if (!(await this.access.isOwner(userId))) return [];

    const [ideas, grants, sources, budget] = await Promise.all([
      this.ideas.find({
        where: { status: 'new' },
        order: { id: 'DESC' },
        take: 50,
      }),
      this.grants.find({ where: { isOpen: true } }),
      this.sources.find(),
      this.llm.budget(now),
    ]);

    return inboxEntries({
      ideas,
      grants,
      sources: sources.map((source) => ({
        ...source,
        name: NAMES.get(source.key) ?? source.key,
      })),
      budget,
      now,
    });
  }

  readonly topic: TopicFactsSource = {
    name: 'income',
    matches: (text) => INCOME_TOPIC.test(text),
    render: async (userId, now) => {
      if (!(await this.access.isOwner(userId))) return null;

      const [ideas, grants, sources, budget, settings, market] =
        await Promise.all([
          this.ideas.find({ order: { id: 'DESC' }, take: 100 }),
          this.grants.find({ where: { isOpen: true } }),
          this.sources.find(),
          this.llm.budget(now),
          this.income.settings(),
          this.market.forPrompt(),
        ]);
      const text = chatFacts({
        ideas,
        lastIdeasStatus: settings.lastIdeasStatus,
        grants,
        market,
        budget,
        sourcesDown: sources
          .filter((s) => s.lastError)
          .map((s) => NAMES.get(s.key) ?? s.key),
        now,
      });
      const checked = (await this.income.anonymizer()).preview(text);

      if (checked.leaks.length > 0) {
        return `Данные модуля «Доход» не переданы модели: в них остались слова из словаря модуля (${checked.leaks.join(', ')}). Скажи владельцу: добавить написание в Доход → Словарь.`;
      }

      return checked.text;
    },
  };
}
