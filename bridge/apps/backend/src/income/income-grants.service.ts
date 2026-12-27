import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { NotifyService } from '../telegram/notify.service';
import { type GrantMark, IncomeGrant } from './entities/income-grant.entity';
import { IncomeSource } from './entities/income-source.entity';
import { type PageFetcher, fetchPage } from './grants/fetch-page';
import type { GrantItem } from './grants/grant-parsers';
import { GRANT_SOURCES, type GrantSource } from './grants/grant-sources';
import {
  openedText,
  reminderText,
  sourceBackText,
  sourceDownText,
} from './grants/grants-text';
import { IncomeService } from './income.service';

const TICK_MS = 30 * 60_000;
// Grants change in days, not minutes: each source is read once in this time.
const READ_EVERY_MS = 20 * 3_600_000;
// A source silent this long is told to the owner once.
const DOWN_AFTER_MS = 48 * 3_600_000;
const REMIND_AT_DAYS = [7, 1];
const DAY_MS = 24 * 3_600_000;

export interface SourceView {
  key: string;
  name: string;
  homepage: string;
  lastAttemptAt: Date | null;
  lastOkAt: Date | null;
  lastError: string | null;
  items: number;
}

export interface CheckResult {
  key: string;
  ok: boolean;
  items: number;
  opened: number;
  error: string | null;
}

// Grants (INCOME-PLAN.md §12): the module only COLLECTS calls from its sources and hands them to the owner — no model, no score, no advice. A pool of
// three independent sources (NLnet, NGI, ФАСИЕ), each read by a pool of two ways (direct, then the bridge's tunnel); a source that fails costs only its
// own calls and is named on the page, and one silent for two days is told once with what to do. A call that opens is told once; one the owner marked
// «Интересно» is reminded of a week and a day before its deadline.
@Injectable()
export class IncomeGrantsService {
  private readonly logger = new Logger(IncomeGrantsService.name);
  private fetcher: PageFetcher = fetchPage;
  private all: GrantSource[] = GRANT_SOURCES;
  private checking = false;

  constructor(
    @InjectRepository(IncomeGrant)
    private readonly grants: Repository<IncomeGrant>,
    @InjectRepository(IncomeSource)
    private readonly sources: Repository<IncomeSource>,
    private readonly income: IncomeService,
    @Optional() private readonly notifier?: NotifyService,
  ) {}

  /** For tests. */
  useFetcher(fetcher: PageFetcher): void {
    this.fetcher = fetcher;
  }

  /** For tests: never the real sites. */
  useSources(sources: GrantSource[]): void {
    this.all = sources;
  }

  list(): Promise<IncomeGrant[]> {
    return this.grants.find({
      order: { isOpen: 'DESC', deadline: 'ASC', id: 'DESC' },
      take: 300,
    });
  }

  async sourceViews(): Promise<SourceView[]> {
    const rows = await this.sources.find();

    return this.all.map((source) => {
      const row = rows.find((r) => r.key === source.key);

      return {
        key: source.key,
        name: source.name,
        homepage: source.homepage,
        lastAttemptAt: row?.lastAttemptAt ?? null,
        lastOkAt: row?.lastOkAt ?? null,
        lastError: row?.lastError ?? null,
        items: row?.items ?? 0,
      };
    });
  }

  async mark(id: number, mark: GrantMark): Promise<IncomeGrant> {
    const grant = await this.grants.findOneBy({ id });

    if (!grant) throw new NotFoundException('Нет такого гранта');

    return this.grants.save({
      ...grant,
      mark,
      ...(mark !== 'interesting' ? { remindedDays: null } : {}),
    });
  }

  @Interval(TICK_MS)
  @LeaderOnly()
  async tick(now = new Date()): Promise<void> {
    try {
      if (!(await this.income.settings()).enabled) return;

      const states = await this.sources.find();
      const due = this.all.filter((source) => {
        const last = states.find((s) => s.key === source.key)?.lastAttemptAt;

        return !last || now.getTime() - last.getTime() >= READ_EVERY_MS;
      });

      if (due.length > 0) await this.check(due, now);

      await this.remind(now);
    } catch (error) {
      this.logger.warn(
        `Income grants tick failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // Reads the given sources (all by default — the page's «Проверить сейчас»), stores what they show, tells what opened and which source broke or came back.
  async check(
    which: GrantSource[] = GRANT_SOURCES,
    now = new Date(),
  ): Promise<CheckResult[]> {
    if (this.checking)
      return which.map((source) => ({
        key: source.key,
        ok: false,
        items: 0,
        opened: 0,
        error: 'проверка уже идёт',
      }));

    this.checking = true;

    try {
      const results: CheckResult[] = [];
      const opened: IncomeGrant[] = [];

      for (const source of which) {
        const state =
          (await this.sources.findOneBy({ key: source.key })) ??
          this.sources.create({
            key: source.key,
            firstAttemptAt: now,
            lastAttemptAt: null,
            lastOkAt: null,
            lastError: null,
            items: 0,
            alertedAt: null,
          });

        state.lastAttemptAt = now;

        try {
          const items = await source.read(this.fetcher, now);

          if (items.length === 0)
            throw new Error(
              'на странице ничего не найдено (сайт мог поменять вёрстку)',
            );

          const newlyOpen = await this.store(source.key, items, now);

          opened.push(...newlyOpen);

          if (state.alertedAt) {
            state.alertedAt = null;
            await this.notifier?.send(sourceBackText(source.name));
          }

          state.lastOkAt = now;
          state.lastError = null;
          state.items = items.length;
          results.push({
            key: source.key,
            ok: true,
            items: items.length,
            opened: newlyOpen.length,
            error: null,
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);

          state.lastError = message.slice(0, 1000);
          results.push({
            key: source.key,
            ok: false,
            items: 0,
            opened: 0,
            error: message,
          });
          this.logger.warn(
            `Income grants: source «${source.name}» failed: ${message}`,
          );

          const since = state.lastOkAt ?? state.firstAttemptAt ?? now;

          if (
            !state.alertedAt &&
            now.getTime() - since.getTime() >= DOWN_AFTER_MS
          ) {
            state.alertedAt = now;
            await this.notifier?.send(
              sourceDownText(
                source.name,
                source.homepage,
                state.lastOkAt,
                message,
              ),
            );
          }
        }

        await this.sources.save(state);
      }

      if (opened.length > 0) await this.notifier?.send(openedText(opened));

      return results;
    } finally {
      this.checking = false;
    }
  }

  // Upserts the source's calls; returns the ones that are open now and were not before (new and open, or closed → open).
  private async store(
    source: string,
    items: GrantItem[],
    now: Date,
  ): Promise<IncomeGrant[]> {
    const known = await this.grants.find({ where: { source } });
    const opened: IncomeGrant[] = [];

    for (const item of items) {
      const row = known.find((k) => k.externalId === item.externalId);
      const deadline = item.deadline
        ? item.deadline.toISOString().slice(0, 10)
        : null;
      const becameOpen = item.isOpen && (!row || !row.isOpen);
      const saved = await this.grants.save({
        ...(row ??
          this.grants.create({
            source,
            externalId: item.externalId,
            mark: 'new',
            remindedDays: null,
            openedAt: null,
          })),
        title: item.title.slice(0, 300),
        url: item.url.slice(0, 500),
        summary: item.summary,
        status: item.status,
        isOpen: item.isOpen,
        deadline,
        seenAt: now,
        ...(becameOpen ? { openedAt: now } : {}),
      });

      if (becameOpen && saved.mark !== 'hidden') opened.push(saved);
    }

    return opened;
  }

  // «Интересно» + open + a deadline: a reminder a week and a day before, each once.
  private async remind(now: Date): Promise<void> {
    const watched = await this.grants.find({
      where: { mark: 'interesting', isOpen: true },
    });

    for (const grant of watched) {
      if (!grant.deadline) continue;

      const daysLeft = Math.ceil(
        (new Date(`${grant.deadline}T00:00:00Z`).getTime() - now.getTime()) /
          DAY_MS,
      );
      const due = REMIND_AT_DAYS.filter(
        (d) =>
          daysLeft <= d &&
          daysLeft >= 0 &&
          (grant.remindedDays === null || d < grant.remindedDays),
      );

      if (due.length === 0) continue;

      const at = Math.min(...due);

      await this.notifier?.send(reminderText(grant, daysLeft));
      await this.grants.save({ ...grant, remindedDays: at });
    }
  }
}
