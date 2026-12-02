import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { NotifyService } from '../telegram/notify.service';
import { ImproveRun } from './entities/improve-run.entity';
import { ImproveSettings } from './entities/improve-settings.entity';
import { ImproveQualityService } from './improve-quality.service';
import { declineDigest } from './proposal-stats';
import { LeaderOnly } from '../leader/leader-only.decorator';

const EVERY_MS = 60 * 60_000;
// The message looks back this far: a week of decisions says little about taste, a month says more.
export const DIGEST_DAYS = 28;
// Moscow is UTC+3 with no daylight saving; the owner's week starts there (the lab digest counts it the same way; improve/ does not import from lab/).
const MOSCOW_OFFSET_MS = 3 * 3_600_000;
const DAY_MS = 24 * 3_600_000;

// 'YYYY-MM-DD' of the Monday of the (Moscow) week the instant falls in.
export function mondayOf(date: Date): string {
  const day = new Date(date.getTime() + MOSCOW_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday

  return new Date(Date.parse(`${day}T00:00:00Z`) - ((weekday + 6) % 7) * DAY_MS)
    .toISOString()
    .slice(0, 10);
}
const SEND_FROM_HOUR = 9;

// A5: once a week, on Monday morning (Moscow), the owner hears which kinds of proposal they do not take — from the reasons they gave on the Analysis and
// Quality pages. The same reasons already go into the next analysis (analysis.ts); this is for the owner, to steer by. Quiet when there is too little to say.
@Injectable()
export class ImproveDeclineDigestService {
  private readonly logger = new Logger(ImproveDeclineDigestService.name);
  private running = false;

  constructor(
    @InjectRepository(ImproveRun)
    private readonly runs: Repository<ImproveRun>,
    @InjectRepository(ImproveSettings)
    private readonly settings: Repository<ImproveSettings>,
    private readonly quality: ImproveQualityService,
    private readonly notifier: NotifyService,
  ) {}

  // This week's Monday has begun and it is past nine in the morning there.
  static isDue(now: Date): boolean {
    const moscow = new Date(now.getTime() + MOSCOW_OFFSET_MS);

    return !(moscow.getUTCDay() === 1 && moscow.getUTCHours() < SEND_FROM_HOUR);
  }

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
        .where("run.kind = 'analysis'")
        .getRawMany<{ userId: number }>();
      let sent = 0;

      for (const { userId } of users) {
        const id = Number(userId);
        const row = await this.settings.findOne({ where: { userId: id } });

        if (row?.lastDeclineDigestWeek === week) continue;

        // Marked first: a failing send is not retried every hour for ever, and a quiet week is not worked out again every hour.
        await this.settings.upsert(
          { userId: id, lastDeclineDigestWeek: week },
          ['userId'],
        );

        const view = await this.quality.proposals(id, DIGEST_DAYS);
        const text = declineDigest(view.proposals, view.closed, DIGEST_DAYS);

        if (text && (await this.notifier.send(text))) sent += 1;
      }

      return sent;
    } catch (error) {
      this.logger.warn(
        `Decline digest failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return 0;
    } finally {
      this.running = false;
    }
  }
}
