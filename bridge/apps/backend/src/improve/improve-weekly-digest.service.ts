import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { NotifyService } from '../telegram/notify.service';
import { ImproveOutcome } from './entities/improve-outcome.entity';
import { ImproveRun } from './entities/improve-run.entity';
import { ImproveSettings } from './entities/improve-settings.entity';
import {
  ImproveDeclineDigestService,
  mondayOf,
} from './improve-decline-digest.service';
import { ImproveQualityService } from './improve-quality.service';
import { weeklyDigest } from './weekly-digest';

const EVERY_MS = 60 * 60_000;
export const WEEKLY_DIGEST_DAYS = 7;
const DAY_MS = 24 * 3_600_000;

// Once a week, on Monday morning (Moscow, the same moment as the «what you do not accept» message), the owner hears how Improve did over the week that
// ended: runs by outcome, merged and waiting pull requests, what failed and why, and what to do about the main cause. Quiet when nothing ran.
@Injectable()
export class ImproveWeeklyDigestService {
  private readonly logger = new Logger(ImproveWeeklyDigestService.name);
  private running = false;

  constructor(
    @InjectRepository(ImproveRun)
    private readonly runs: Repository<ImproveRun>,
    @InjectRepository(ImproveOutcome)
    private readonly outcomes: Repository<ImproveOutcome>,
    @InjectRepository(ImproveSettings)
    private readonly settings: Repository<ImproveSettings>,
    private readonly quality: ImproveQualityService,
    private readonly notifier: NotifyService,
  ) {}

  @Interval(EVERY_MS)
  @LeaderOnly()
  async sweep(now = new Date()): Promise<number> {
    if (this.running || !ImproveDeclineDigestService.isDue(now)) return 0;

    this.running = true;

    try {
      const week = mondayOf(now);
      const users = await this.runs
        .createQueryBuilder('run')
        .select('DISTINCT run.userId', 'userId')
        .getRawMany<{ userId: number }>();
      let sent = 0;

      for (const { userId } of users) {
        const id = Number(userId);
        const row = await this.settings.findOne({ where: { userId: id } });

        if (row?.lastWeeklyDigestWeek === week) continue;

        // Marked first: a failing send is not retried every hour for ever, and a quiet week is not worked out again every hour.
        await this.settings.upsert({ userId: id, lastWeeklyDigestWeek: week }, [
          'userId',
        ]);

        const text = await this.compose(id, now);

        if (text && (await this.notifier.send(text))) sent += 1;
      }

      return sent;
    } catch (error) {
      this.logger.warn(
        `Weekly digest failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return 0;
    } finally {
      this.running = false;
    }
  }

  async compose(userId: number, now: Date): Promise<string | null> {
    const since = new Date(now.getTime() - WEEKLY_DIGEST_DAYS * DAY_MS);
    const runs = await this.runs.find({
      where: { userId, createdAt: MoreThan(since) },
      select: { kind: true, status: true, createdAt: true },
    });

    if (runs.length === 0) return null;

    const outcomes = await this.outcomes.find({
      where: [
        { userId, state: 'open' },
        { userId, openedAt: MoreThan(since) },
        { userId, mergedAt: MoreThan(since) },
        { userId, closedAt: MoreThan(since) },
      ],
      select: {
        state: true,
        openedAt: true,
        mergedAt: true,
        closedAt: true,
        costUsd: true,
      },
    });

    return weeklyDigest({
      runs,
      outcomes,
      failures: await this.quality.failures(userId, WEEKLY_DIGEST_DAYS),
      days: WEEKLY_DIGEST_DAYS,
      now,
    });
  }
}
