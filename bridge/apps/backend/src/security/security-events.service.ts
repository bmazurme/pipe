import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, MoreThan, Repository } from 'typeorm';

import { redact } from '../logs/redact';
import { NotifyService } from '../telegram/notify.service';
import { SecurityEvent } from './entities/security-event.entity';
import { currentOrigin } from './request-context';
import {
  BURST_RULES,
  burstDue,
  formatSecurityAlert,
  notifiesAtOnce,
  severityOf,
  type SecurityKind,
  type SecuritySeverity,
} from './security-rules';
import { LeaderOnly } from '../leader/leader-only.decorator';

export const RETENTION_DAYS = 365;
// The same refused key from the same place, again and again (a client that polls with a dead key), is one line per this long.
export const DEDUPE_MS: Partial<Record<SecurityKind, number>> = {
  'key.rejected': 5 * 60_000,
};
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SecurityEventInput {
  kind: SecurityKind;
  userId?: number | null;
  subject?: string | null;
  detail?: string | null;
  /** The caller has told the owner already (a Telegram message of its own): the journal records, and does not repeat it. */
  silent?: boolean;
  /** Taken from the request in flight when not given. */
  ip?: string | null;
  userAgent?: string | null;
}

// S10: the security journal. record() is fire-and-forget by contract, like AppLogService: instrumentation must never be able to fail, or
// slow, the sign-in or the action it watches.
@Injectable()
export class SecurityEventsService {
  private readonly logger = new Logger(SecurityEventsService.name);
  // When each kind last raised a burst alarm — in memory: a restart may repeat one alarm, which is the safe way to be wrong.
  private readonly lastBurst = new Map<SecurityKind, number>();
  private readonly seen = new Map<string, number>();

  constructor(
    @InjectRepository(SecurityEvent)
    private readonly repository: Repository<SecurityEvent>,
    @Optional() private readonly notify?: NotifyService,
  ) {}

  record(input: SecurityEventInput): void {
    void this.store(input).catch((error: unknown) =>
      this.logger.warn(
        `Could not store a security event: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }

  /** The same, awaitable — for tests and for the places that need the row to exist before going on. Null when it was left out as a repeat. */
  async store(input: SecurityEventInput): Promise<SecurityEvent | null> {
    const origin = currentOrigin();
    const window = DEDUPE_MS[input.kind];

    if (window !== undefined) {
      const key = `${input.kind}|${input.subject ?? ''}|${input.detail ?? ''}|${input.ip ?? origin?.ip ?? ''}`;
      const last = this.seen.get(key);
      const now = Date.now();

      if (last !== undefined && now - last < window) return null;

      this.seen.set(key, now);

      // Bounded: forget what is older than the window once the memory grows.
      if (this.seen.size > 1000) {
        for (const [k, at] of this.seen)
          if (now - at >= window) this.seen.delete(k);
      }
    }

    const severity = severityOf(input.kind);
    const row = await this.repository.save(
      this.repository.create({
        userId: input.userId ?? null,
        kind: input.kind,
        severity,
        ip:
          (input.ip !== undefined ? input.ip : (origin?.ip ?? null))?.slice(
            0,
            64,
          ) ?? null,
        userAgent:
          (input.userAgent !== undefined
            ? input.userAgent
            : (origin?.userAgent ?? null)
          )?.slice(0, 255) ?? null,
        subject: input.subject ? redact(input.subject).slice(0, 160) : null,
        detail: input.detail ? redact(input.detail).slice(0, 300) : null,
        notified: false,
      }),
    );

    if (notifiesAtOnce(input.kind) && input.silent !== true) {
      await this.tell(row);
    }

    await this.checkBurst(input.kind, row.userId);

    return row;
  }

  private async tell(row: SecurityEvent): Promise<void> {
    if (!this.notify) return;

    const sent = await this.notify
      .send(formatSecurityAlert(row), { urgent: true })
      .catch(() => false);

    if (sent) await this.repository.update(row.id, { notified: true });
  }

  // A pile of small events is an alarm of its own (five refused sign-ins in ten minutes), once per cooldown.
  private async checkBurst(
    kind: SecurityKind,
    userId: number | null,
  ): Promise<void> {
    const rule = BURST_RULES[kind];

    if (!rule) return;

    const nowMs = Date.now();
    const recent = await this.repository.count({
      where: {
        kind,
        createdAt: MoreThan(new Date(nowMs - rule.withinMinutes * 60_000)),
      },
    });
    const due = burstDue(kind, recent, this.lastBurst.get(kind) ?? null, nowMs);

    if (!due) return;

    this.lastBurst.set(kind, nowMs);

    const burst = await this.repository.save(
      this.repository.create({
        userId,
        kind: 'burst',
        severity: severityOf('burst'),
        ip: null,
        userAgent: null,
        subject: `${recent} ${due.what} за ${due.withinMinutes} мин`,
        detail: null,
        notified: false,
      }),
    );

    await this.tell(burst);
  }

  async list(query: {
    days?: number;
    kind?: SecurityKind;
    severity?: SecuritySeverity;
    limit?: number;
  }): Promise<SecurityEvent[]> {
    return this.repository.find({
      where: {
        createdAt: MoreThan(new Date(Date.now() - (query.days ?? 30) * DAY_MS)),
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.severity ? { severity: query.severity } : {}),
      },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: Math.min(Math.max(query.limit ?? 200, 1), 500),
    });
  }

  /** Counts by severity and by kind over the period, and when the last alarm was. */
  async summary(days: number): Promise<{
    days: number;
    total: number;
    bySeverity: Record<string, number>;
    byKind: Record<string, number>;
    lastAlertAt: Date | null;
  }> {
    const since = new Date(Date.now() - days * DAY_MS);
    const rows = await this.repository
      .createQueryBuilder('event')
      .select('event.kind', 'kind')
      .addSelect('event.severity', 'severity')
      .addSelect('COUNT(*)', 'count')
      .where('event.createdAt > :since', { since })
      .groupBy('event.kind')
      .addGroupBy('event.severity')
      .getRawMany<{ kind: string; severity: string; count: string }>();
    const bySeverity: Record<string, number> = {};
    const byKind: Record<string, number> = {};

    for (const row of rows) {
      bySeverity[row.severity] =
        (bySeverity[row.severity] ?? 0) + Number(row.count);
      byKind[row.kind] = (byKind[row.kind] ?? 0) + Number(row.count);
    }

    const lastAlert = await this.repository.findOne({
      where: { severity: 'alert', createdAt: MoreThan(since) },
      order: { createdAt: 'DESC' },
    });

    return {
      days,
      total: Object.values(byKind).reduce((a, b) => a + b, 0),
      bySeverity,
      byKind,
      lastAlertAt: lastAlert?.createdAt ?? null,
    };
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  @LeaderOnly()
  async prune(): Promise<void> {
    try {
      const result = await this.repository.delete({
        createdAt: LessThan(new Date(Date.now() - RETENTION_DAYS * DAY_MS)),
      });

      if (result.affected) {
        this.logger.log(
          `Pruned ${result.affected} security events older than ${RETENTION_DAYS}d`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Security event prune failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
