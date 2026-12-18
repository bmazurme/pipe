import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { NotifyService } from '../telegram/notify.service';
import { RehearsalReportDto } from './dto/rehearsal.dto';
import { FailoverRehearsal } from './entities/failover-rehearsal.entity';
import {
  assessRehearsals,
  type RehearsalAssessment,
  type RehearsalData,
  rehearsalAlert,
  type RehearsalRow,
} from './rehearsal';

// A few months of weeks: enough for «refused since when» through a run of failures.
const KEEP = 12;
const CHECK_EVERY_MS = 60 * 60_000;
const ALERT_EVERY_MS = 24 * 60 * 60_000;

export interface RehearsalView extends RehearsalAssessment {
  recent: {
    ranAt: string;
    host: string;
    ok: boolean;
    leader: string;
    direction: string;
    seconds: number | null;
    checks: { name: string; ok: boolean; detail: string | null }[];
  }[];
}

@Injectable()
export class RehearsalService {
  private readonly logger = new Logger(RehearsalService.name);
  // In memory, like the restore drill: a restart repeats at most one message per day, and never one on boot itself.
  private lastAlertAt = Date.now();

  constructor(
    @InjectRepository(FailoverRehearsal)
    private readonly rehearsals: Repository<FailoverRehearsal>,
    private readonly notifier: NotifyService,
  ) {}

  async record(
    userId: number,
    dto: RehearsalReportDto,
    now = new Date(),
  ): Promise<void> {
    const data: RehearsalData = {
      host: dto.host,
      ok: dto.ok,
      leader: dto.leader,
      direction: dto.direction,
      seconds: dto.seconds ?? null,
      checks: dto.checks.map((check) => ({
        name: check.name,
        ok: check.ok,
        detail: check.ok ? null : (check.detail ?? null),
      })),
    };

    await this.rehearsals.insert({ userId, ranAt: now, data });

    const old = await this.rehearsals.find({
      where: { userId },
      order: { ranAt: 'DESC', id: 'DESC' },
      skip: KEEP,
      select: { id: true },
    });

    if (old.length > 0) await this.rehearsals.delete(old.map((row) => row.id));

    // A refused rehearsal is told at once; the daily reminder below covers «late», which no report announces.
    if (!dto.ok) await this.alert(userId, now);
  }

  async view(userId: number, now = new Date()): Promise<RehearsalView> {
    const rows = await this.load(userId);

    return {
      ...assessRehearsals(rows, now),
      recent: rows.slice(0, 6).map((row) => ({
        ranAt: row.ranAt.toISOString(),
        host: row.data.host,
        ok: row.data.ok,
        leader: row.data.leader,
        direction: row.data.direction,
        seconds: row.data.seconds ?? null,
        checks: row.data.checks.map((check) => ({
          name: check.name,
          ok: check.ok,
          detail: check.detail ?? null,
        })),
      })),
    };
  }

  // «No rehearsal for three weeks» is the one case no report announces, so something has to look. One message a day while it stays true.
  @Interval(CHECK_EVERY_MS)
  @LeaderOnly()
  async lateTick(): Promise<void> {
    if (Date.now() - this.lastAlertAt < ALERT_EVERY_MS) return;

    try {
      const rows = await this.rehearsals
        .createQueryBuilder('r')
        .select('DISTINCT r.userId', 'userId')
        .getRawMany<{ userId: number }>();

      for (const { userId } of rows)
        await this.alert(Number(userId), new Date());
    } catch (error) {
      this.logger.warn(
        `Rehearsal check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async alert(userId: number, now: Date): Promise<void> {
    const text = rehearsalAlert(assessRehearsals(await this.load(userId), now));

    if (text && (await this.notifier.send(text, { urgent: true }))) {
      this.lastAlertAt = Date.now();
    }
  }

  private async load(userId: number): Promise<RehearsalRow[]> {
    const rows = await this.rehearsals.find({
      where: { userId },
      order: { ranAt: 'DESC', id: 'DESC' },
      take: KEEP,
    });

    return rows.map((row) => ({ ranAt: row.ranAt, data: row.data }));
  }
}
