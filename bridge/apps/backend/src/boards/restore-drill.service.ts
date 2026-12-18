import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { NotifyService } from '../telegram/notify.service';
import {
  RestoreDrillReportDto,
  UploadsCheckDto,
} from './dto/restore-drill.dto';
import { RestoreDrill } from './entities/restore-drill.entity';
import {
  assessDrills,
  type DrillAssessment,
  type DrillData,
  drillAlert,
  type DrillRow,
  splitBySource,
  type UploadsCheck,
} from './restore-drill';
import { LeaderOnly } from '../leader/leader-only.decorator';

// Enough for «the last ok one» and «the one before it» even through a run of failures, and a year of months.
const KEEP = 24;
const CHECK_EVERY_MS = 60 * 60_000;
const ALERT_EVERY_MS = 24 * 60 * 60_000;
const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const MAX_COUNTED_TABLES = 40;

export interface DrillRecent {
  ranAt: string;
  host: string;
  ok: boolean;
  backupCreatedAt: string | null;
  restoreSeconds: number | null;
  tables: number | null;
  rows: number | null;
  lastMigration: string | null;
  error: string | null;
}

/** The drills of something other than the main dump: the other site's dump, a notes/places database. Only sources that have reported at least once appear. */
export interface SourceDrillView extends DrillAssessment {
  source: string;
  recent: DrillRecent[];
}

export interface DrillView extends DrillAssessment {
  sources: SourceDrillView[];
  recent: {
    ranAt: string;
    host: string;
    ok: boolean;
    backupCreatedAt: string | null;
    restoreSeconds: number | null;
    tables: number | null;
    rows: number | null;
    lastMigration: string | null;
    error: string | null;
  }[];
  counts: Record<string, number>;
}

function recentOf(row: DrillRow): DrillRecent {
  return {
    ranAt: row.ranAt.toISOString(),
    host: row.data.host,
    ok: row.data.ok,
    backupCreatedAt: row.data.backupCreatedAt ?? null,
    restoreSeconds: row.data.restoreSeconds ?? null,
    tables: row.data.tables ?? null,
    rows: row.data.rows ?? null,
    lastMigration: row.data.lastMigration ?? null,
    error: row.data.error ?? null,
  };
}

// The numbers are whole and non-negative by validation; the sample is kept only as plain file names (what a stored name looks like), at most three.
function cleanUploads(dto: UploadsCheckDto): UploadsCheck {
  return {
    rows: dto.rows,
    found: dto.found,
    binned: dto.binned,
    mismatched: dto.mismatched,
    missing: dto.missing,
    sample: (dto.sample ?? [])
      .filter((name) => /^[A-Za-z0-9._-]{1,80}$/.test(name))
      .slice(0, 3),
  };
}

function cleanCounts(
  counts: Record<string, unknown> | null | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};

  for (const [table, value] of Object.entries(counts ?? {})) {
    if (Object.keys(out).length >= MAX_COUNTED_TABLES) break;

    if (
      TABLE_NAME.test(table) &&
      Number.isInteger(value) &&
      (value as number) >= 0
    ) {
      out[table] = value as number;
    }
  }

  return out;
}

@Injectable()
export class RestoreDrillService {
  private readonly logger = new Logger(RestoreDrillService.name);
  // In memory, like the drift digest: a restart repeats at most one message per day, and never one on boot itself.
  private lastAlertAt = Date.now();

  constructor(
    @InjectRepository(RestoreDrill)
    private readonly drills: Repository<RestoreDrill>,
    private readonly notifier: NotifyService,
  ) {}

  async record(
    userId: number,
    dto: RestoreDrillReportDto,
    now = new Date(),
  ): Promise<void> {
    const data: DrillData = {
      source: dto.source ?? null,
      host: dto.host,
      ok: dto.ok,
      backupCreatedAt: dto.backupCreatedAt ?? null,
      restoreSeconds: dto.restoreSeconds ?? null,
      tables: dto.tables ?? null,
      rows: dto.rows ?? null,
      counts: cleanCounts(dto.counts),
      lastMigration: dto.lastMigration ?? null,
      uploads: dto.uploads ? cleanUploads(dto.uploads) : null,
      error: dto.ok ? null : (dto.error ?? null),
    };

    await this.drills.insert({ userId, ranAt: now, data });

    // The newest KEEP of each source stay (a source that reports weekly must not push another one out).
    const all = await this.drills.find({
      where: { userId },
      order: { ranAt: 'DESC', id: 'DESC' },
      select: { id: true, data: true },
    });
    const seen = new Map<string, number>();
    const old = all.filter((row) => {
      const key = row.data.source ?? '';
      const count = (seen.get(key) ?? 0) + 1;

      seen.set(key, count);

      return count > KEEP;
    });

    if (old.length > 0) await this.drills.delete(old.map((row) => row.id));

    // A failed drill is told at once; the daily reminder below covers «late», which no report announces.
    if (!dto.ok) await this.alert(userId, now);
  }

  async view(userId: number, now = new Date()): Promise<DrillView> {
    const { main, others } = splitBySource(await this.load(userId));
    const assessment = assessDrills(main, now);
    const lastOk = main.find((row) => row.data.ok);

    return {
      ...assessment,
      counts: lastOk?.data.counts ?? {},
      recent: main.slice(0, 6).map(recentOf),
      sources: [...others.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([source, rows]) => ({
          source,
          ...assessDrills(rows, now),
          recent: rows.slice(0, 3).map(recentOf),
        })),
    };
  }

  // «Not done for more than 35 days» is the one case no report announces, so something has to look. One message a day while it stays true.
  @Interval(CHECK_EVERY_MS)
  @LeaderOnly()
  async lateTick(): Promise<void> {
    if (Date.now() - this.lastAlertAt < ALERT_EVERY_MS) return;

    try {
      const rows = await this.drills
        .createQueryBuilder('d')
        .select('DISTINCT d.userId', 'userId')
        .getRawMany<{ userId: number }>();

      for (const { userId } of rows)
        await this.alert(Number(userId), new Date());
    } catch (error) {
      this.logger.warn(
        `Restore-drill check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // Every source on its own: the main dump, and each other one that has ever reported. One message per source, so a late notes backup is not hidden by a fine main one.
  private async alert(userId: number, now: Date): Promise<void> {
    const { main, others } = splitBySource(await this.load(userId));
    const texts = [
      drillAlert(assessDrills(main, now)),
      ...[...others.entries()].map(([source, rows]) =>
        drillAlert(assessDrills(rows, now), source),
      ),
    ].filter((text): text is string => text !== null);

    for (const text of texts) {
      if (await this.notifier.send(text, { urgent: true })) {
        this.lastAlertAt = Date.now();
      }
    }
  }

  private async load(userId: number): Promise<DrillRow[]> {
    const rows = await this.drills.find({
      where: { userId },
      order: { ranAt: 'DESC', id: 'DESC' },
      take: KEEP * 8,
    });

    return rows.map((row) => ({ ranAt: row.ranAt, data: row.data }));
  }
}
