import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { BoardsService, isUpdatable } from './boards.service';
import { BoardAutoUpdateSettings } from './entities/board-auto-update-settings.entity';
import { BoardReport } from './entities/board-report.entity';
import { ScriptUpdate } from './entities/script-update.entity';
import { LeaderOnly } from '../leader/leader-only.decorator';
import {
  decideScripts,
  SCRIPTS_SETTLE_MS,
  type ScriptsFacts,
} from './scripts-auto-update';
import { inWindow } from './worker-auto-update';

const CHECK_EVERY_MS = 5 * 60_000;
// The board reports about hourly; an update is decided only on a report this young (the list of outdated scripts in it is what the decision is made from).
const FRESH_REPORT_MS = 3 * 60 * 60_000;

// Settings are shared with the worker auto-update (one row, one window): see WorkerAutoUpdateService for saving and viewing them.
@Injectable()
export class ScriptsAutoUpdateService {
  private readonly logger = new Logger(ScriptsAutoUpdateService.name);
  private running = false;

  constructor(
    @InjectRepository(BoardAutoUpdateSettings)
    private readonly settings: Repository<BoardAutoUpdateSettings>,
    @InjectRepository(BoardReport)
    private readonly reports: Repository<BoardReport>,
    @InjectRepository(ScriptUpdate)
    private readonly updates: Repository<ScriptUpdate>,
    private readonly boards: BoardsService,
  ) {}

  @Interval(CHECK_EVERY_MS)
  @LeaderOnly()
  async tick(): Promise<void> {
    if (this.running) return;

    this.running = true;

    try {
      const enabled = await this.settings.find({ where: { scripts: true } });

      for (const row of enabled) await this.runFor(row);
    } catch (error) {
      this.logger.warn(
        `Scripts auto-update check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  // At most ONE decision per user per check. Returns the host it made a decision for, or null.
  async runFor(
    row: BoardAutoUpdateSettings,
    now = new Date(),
  ): Promise<string | null> {
    if (!inWindow(row.window, row.timezone, now)) return null;

    const reports = await this.reports.find({ where: { userId: row.userId } });

    if (reports.length === 0) return null;

    const decisions = await this.updates.find({
      where: {
        userId: row.userId,
        kind: 'scripts',
        host: In(reports.map((report) => report.host)),
      },
      order: { id: 'DESC' },
    });
    const lastOf = (host: string) =>
      decisions.find((decision) => decision.host === host) ?? null;
    const busyBoards = new Set(
      decisions
        .filter(
          (decision) =>
            decision.status === 'pending' ||
            (decision.finishedAt !== null &&
              now.getTime() - decision.finishedAt.getTime() <
                SCRIPTS_SETTLE_MS),
        )
        .map((decision) => decision.host),
    );

    for (const report of reports) {
      const last = lastOf(report.host);
      const facts: ScriptsFacts = {
        host: report.host,
        reportedAt: report.reportedAt,
        mainSha: report.mainSha,
        updatable: report.scripts.filter(
          (script) =>
            script.status === 'outdated' &&
            isUpdatable(script.repoPath, report.agentVersion),
        ).length,
        pending: last?.status === 'pending',
        last: last
          ? {
              status: last.status,
              finishedAt: last.finishedAt,
              sha: last.sha,
            }
          : null,
        fresh: now.getTime() - report.reportedAt.getTime() <= FRESH_REPORT_MS,
      };
      const verdict = decideScripts(facts, {
        now,
        anyOtherBusy: [...busyBoards].some((host) => host !== report.host),
      });

      if (!verdict.update) continue;

      try {
        await this.boards.requestUpdate(row.userId, report.host, 'auto');
        this.logger.log(
          `Board ${report.host}: scripts update requested automatically (${facts.updatable} script(s), commit ${report.mainSha.slice(0, 7)})`,
        );

        return report.host;
      } catch (error) {
        this.logger.warn(
          `Board ${report.host}: automatic scripts update not requested: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return null;
  }
}
