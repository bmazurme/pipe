import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, MoreThanOrEqual, Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { NotifyService } from '../telegram/notify.service';
import { IncomeMarketJob } from './entities/income-market-job.entity';
import { IncomeSettings } from './entities/income-settings.entity';
import { IncomeSource } from './entities/income-source.entity';
import { type PageFetcher, fetchPage } from './grants/fetch-page';
import { IncomeProfileService } from './income-profile.service';
import { IncomeService } from './income.service';
import { localTime } from './local-time';
import { MARKET_SOURCES, type MarketSource } from './market/market-sources';
import {
  type MarketTrends,
  WINDOW_DAYS,
  marketForPrompt,
  marketTrends,
  weeklyMarketText,
} from './market/market-trends';

const TICK_MS = 30 * 60_000;
// Remotive asks for at most 4 reads a day; a board is read once in this time.
const READ_EVERY_MS = 20 * 3_600_000;
const DOWN_AFTER_MS = 48 * 3_600_000;
const KEEP_DAYS = 120;
const DAY_MS = 24 * 3_600_000;
const LATEST_HOUR = 21;

export interface MarketSourceView {
  key: string;
  name: string;
  homepage: string;
  lastOkAt: Date | null;
  lastError: string | null;
  items: number;
}

export interface MarketCheck {
  key: string;
  ok: boolean;
  seen: number;
  added: number;
  error: string | null;
}

// The market as data (INCOME-PLAN.md §12: foreign boards only tell what is in demand and where it goes; no posting is shown to the owner). A pool of
// three boards (Remotive, Remote OK, Himalayas), each read once a day by the pool of two ways (direct, then the bridge's tunnel); a board that fails
// costs only its own postings and is named, one silent for two days is told once. Only the vocabulary terms of a posting are kept. The trends go into
// the ideas' prompt (aggregates only), to the page, and once a week to Telegram on the ideas' day.
@Injectable()
export class IncomeMarketService {
  private readonly logger = new Logger(IncomeMarketService.name);
  private fetcher: PageFetcher = fetchPage;
  private all: MarketSource[] = MARKET_SOURCES;
  private checking = false;

  constructor(
    @InjectRepository(IncomeMarketJob)
    private readonly jobs: Repository<IncomeMarketJob>,
    @InjectRepository(IncomeSource)
    private readonly sources: Repository<IncomeSource>,
    @InjectRepository(IncomeSettings)
    private readonly settingsRepo: Repository<IncomeSettings>,
    private readonly income: IncomeService,
    private readonly profiles: IncomeProfileService,
    @Optional() private readonly notifier?: NotifyService,
  ) {}

  /** For tests: never the real boards. */
  useSources(sources: MarketSource[], fetcher: PageFetcher): void {
    this.all = sources;
    this.fetcher = fetcher;
  }

  private stateKey(key: string): string {
    return `market:${key}`;
  }

  async sourceViews(): Promise<MarketSourceView[]> {
    const rows = await this.sources.find();

    return this.all.map((source) => {
      const row = rows.find((r) => r.key === this.stateKey(source.key));

      return {
        key: source.key,
        name: source.name,
        homepage: source.homepage,
        lastOkAt: row?.lastOkAt ?? null,
        lastError: row?.lastError ?? null,
        items: row?.items ?? 0,
      };
    });
  }

  async trends(now = new Date(), profileText?: string): Promise<MarketTrends> {
    const rows = await this.jobs.find({
      where: {
        firstSeenAt: MoreThanOrEqual(
          new Date(now.getTime() - 2 * WINDOW_DAYS * DAY_MS),
        ),
      },
    });

    return marketTrends(
      rows,
      now,
      profileText ?? (await this.profiles.profileText()),
    );
  }

  /** The market for the ideas' prompt — aggregates only; empty while there is too little data. Never throws: ideas go on without it. */
  async forPrompt(): Promise<string> {
    try {
      return marketForPrompt(await this.trends(new Date(), ''));
    } catch (error) {
      this.logger.warn(
        `Income market for the prompt failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return '';
    }
  }

  @Interval(TICK_MS)
  @LeaderOnly()
  async tick(now = new Date()): Promise<void> {
    try {
      const settings = await this.income.settings();

      if (!settings.enabled) return;

      const states = await this.sources.find();
      const due = this.all.filter((source) => {
        const last = states.find(
          (s) => s.key === this.stateKey(source.key),
        )?.lastAttemptAt;

        return !last || now.getTime() - last.getTime() >= READ_EVERY_MS;
      });

      if (due.length > 0) await this.check(due, now);

      await this.weekly(settings, now);
    } catch (error) {
      this.logger.warn(
        `Income market tick failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async check(
    which: MarketSource[] = this.all,
    now = new Date(),
  ): Promise<MarketCheck[]> {
    if (this.checking)
      return which.map((s) => ({
        key: s.key,
        ok: false,
        seen: 0,
        added: 0,
        error: 'проверка уже идёт',
      }));

    this.checking = true;

    try {
      const results: MarketCheck[] = [];

      for (const source of which) {
        const key = this.stateKey(source.key);
        const state =
          (await this.sources.findOneBy({ key })) ??
          this.sources.create({
            key,
            firstAttemptAt: now,
            lastAttemptAt: null,
            lastOkAt: null,
            lastError: null,
            items: 0,
            alertedAt: null,
          });

        state.lastAttemptAt = now;

        try {
          const seen = await source.read(this.fetcher);

          if (seen.length === 0)
            throw new Error('пустой список вакансий (сайт мог поменять API)');

          const known = new Set(
            (
              await this.jobs.find({
                where: { source: source.key },
                select: { jobId: true },
              })
            ).map((row) => row.jobId),
          );
          const fresh = [
            ...new Map(
              seen
                .filter((job) => job.id && !known.has(job.id))
                .map((job) => [job.id, job]),
            ).values(),
          ];

          if (fresh.length > 0) {
            await this.jobs.save(
              fresh.map((job) =>
                this.jobs.create({
                  source: source.key,
                  jobId: job.id.slice(0, 300),
                  firstSeenAt: now,
                  terms: job.terms,
                  worldwide: job.worldwide,
                }),
              ),
            );
          }

          if (state.alertedAt) {
            state.alertedAt = null;
            await this.notifier?.send(
              `✅ Доход · рынок: «${source.name}» снова читается.\n\nЧТО СДЕЛАТЬ: ничего.`,
            );
          }

          state.lastOkAt = now;
          state.lastError = null;
          state.items = seen.length;
          results.push({
            key: source.key,
            ok: true,
            seen: seen.length,
            added: fresh.length,
            error: null,
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          const since = state.lastOkAt ?? state.firstAttemptAt ?? now;

          state.lastError = message.slice(0, 1000);
          results.push({
            key: source.key,
            ok: false,
            seen: 0,
            added: 0,
            error: message,
          });
          this.logger.warn(
            `Income market: board «${source.name}» failed: ${message}`,
          );

          if (
            !state.alertedAt &&
            now.getTime() - since.getTime() >= DOWN_AFTER_MS
          ) {
            state.alertedAt = now;
            await this.notifier?.send(
              [
                `⚠️ Доход · рынок: «${source.name}» не читается ${state.lastOkAt ? `с ${state.lastOkAt.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} (МСК)` : 'ни разу'} — ${message}`,
                '',
                'Остальные доски работают; динамика считается по ним.',
                '',
                `ЧТО СДЕЛАТЬ: 1) откройте ${source.homepage} в браузере — если сайт не открывается, ждите, чтение повторяется само; 2) если открывается, а модуль пишет «сайт мог поменять API», нужен PR в разбор (bridge/apps/backend/src/income/market/market-sources.ts); 3) статус — Доход → Рынок.`,
              ].join('\n'),
            );
          }
        }

        await this.sources.save(state);
      }

      await this.jobs.delete({
        firstSeenAt: LessThan(new Date(now.getTime() - KEEP_DAYS * DAY_MS)),
      });

      return results;
    } finally {
      this.checking = false;
    }
  }

  // Once a week, on the ideas' day from the digest hour: where the market goes. Marked before it is sent, so a restart never repeats it.
  private async weekly(settings: IncomeSettings, now: Date): Promise<void> {
    const local = localTime(now, settings.timezone);

    if (
      local.weekday !== settings.ideasWeekday ||
      local.hour < settings.digestHour ||
      local.hour >= LATEST_HOUR
    )
      return;
    if (settings.lastMarketDate === local.date) return;

    await this.settingsRepo.update(
      { id: settings.id },
      { lastMarketDate: local.date },
    );

    const trends = await this.trends(now);

    if (trends.jobsNow === 0) return;

    await this.notifier?.send(weeklyMarketText(trends));
  }
}
