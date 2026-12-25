import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { ImproveRun } from '../improve/entities/improve-run.entity';
import { NotifyService } from '../telegram/notify.service';
import { formatPrList, prNumbersFromSubjects } from './deploy-prs';
import { DeployRecord, DeployResult } from './entities/deploy-record.entity';
import { GithubApiService } from './github-api.service';
import { LeaderService } from '../leader/leader.service';
import { LoopControlService } from './loop-control.service';

export interface DeployReport {
  result: DeployResult;
  sha: string;
  previousSha?: string;
  detail?: string;
  // Which site ran the release (`pi` when the board did not say).
  site?: string;
}

export const DEFAULT_DEPLOY_SITE = 'pi';

export interface DeployOutcome {
  prNumbers: number[];
  // True when this report stopped the automation.
  paused: boolean;
  // A report for a release already recorded with the same result (a retry): nothing was done again.
  duplicate: boolean;
}

// How long the answer to a board may wait for GitHub to say which pull requests were in a release. The board's agent gives up on a reply after 10 s and
// sends the report again; GitHub's own timeout is 20 s, so a slow GitHub used to make every report a retry (2026-12-25). Past this the report is
// stored without the PR list — exactly what already happens when GitHub fails — and still pauses on a rollback.
export const COMMIT_LOOKUP_MS = 5_000;

// `work`, or a rejection after `ms`. The late result of `work` is dropped (its rejection is swallowed, so nothing is left unhandled).
function withinMs<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  work.catch(() => undefined);

  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`GitHub did not answer in ${ms / 1000} s`)),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

// Postgres 23505: a unique index refused the row (TypeORM wraps the driver's error as `driverError`).
function isUniqueViolation(error: unknown): boolean {
  const e = error as {
    code?: unknown;
    driverError?: { code?: unknown };
  } | null;

  return e?.code === '23505' || e?.driverError?.code === '23505';
}

@Injectable()
export class LoopDeployService {
  private readonly logger = new Logger(LoopDeployService.name);

  constructor(
    @InjectRepository(DeployRecord)
    private readonly records: Repository<DeployRecord>,
    @InjectRepository(ImproveRun)
    private readonly runs: Repository<ImproveRun>,
    private readonly github: GithubApiService,
    private readonly notifier: NotifyService,
    @Optional() private readonly control?: LoopControlService,
    @Optional() private readonly leader?: LeaderService,
  ) {}

  // The deploying board says how a release went. A release that did not come up stops the automation (it would keep building on a main
  // that does not run) and tells the owner which pull requests were in it; one that went out is just recorded.
  async record(report: DeployReport): Promise<DeployOutcome> {
    const site = report.site ?? DEFAULT_DEPLOY_SITE;
    const existing = await this.records.findOne({
      where: { sha: report.sha, result: report.result, site },
    });

    if (existing) {
      return { prNumbers: existing.prNumbers, paused: false, duplicate: true };
    }

    const prNumbers = await this.pullRequestsIn(report);

    try {
      await this.records.save(
        this.records.create({
          sha: report.sha,
          previousSha: report.previousSha ?? null,
          result: report.result,
          site,
          detail: report.detail?.slice(0, 500) ?? null,
          prNumbers,
        }),
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      // The same report came twice at once: the board's agent gives up on a slow answer after 10 s and sends it again, while the first request is still
      // asking GitHub which pull requests were in the release — both found no record, one saved it. The second is a retry like any other (a duplicate,
      // answered 200), not a 500 that makes the board keep the report and try again (2026-12-25).
      const stored = await this.records.findOne({
        where: { sha: report.sha, result: report.result, site },
      });

      return {
        prNumbers: stored?.prNumbers ?? prNumbers,
        paused: false,
        duplicate: true,
      };
    }

    if (report.result === 'deployed') {
      await this.resumeAfterRecovery(report, site);

      return { prNumbers, paused: false, duplicate: false };
    }

    const short = report.sha.slice(0, 7);
    const where = site === DEFAULT_DEPLOY_SITE ? '' : ` на площадке ${site}`;
    const reason = `версия ${short} (${formatPrList(prNumbers)})${where} ${report.result === 'rolled_back' ? 'откатилась' : 'не поднялась'}`;

    if (prNumbers.length > 0) {
      await this.runs
        .update(
          { prNumber: In(prNumbers), kind: 'issue' },
          {
            note: `⚠️ Релиз ${short} с этим PR ${report.result === 'rolled_back' ? 'откатился' : 'не поднялся'} — проверьте, прежде чем повторять задачу`,
          },
        )
        .catch((error) =>
          this.logger.warn(
            `Could not mark the runs of ${formatPrList(prNumbers)}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }

    if (!this.pausesFor(site)) {
      // A site that is not the one this bridge runs on (the standby cloud VM reporting to the home leader, the home boards reporting to a VM
      // that took over): its failure is the owner's to see, but the automation builds on the site that serves, so it keeps going.
      await this.notifier.send(
        `⚠️ ${reason}. Это не та площадка, где работает bridge, поэтому автоматика не остановлена.`,
        { urgent: true },
      );

      return { prNumbers, paused: false, duplicate: false };
    }

    await this.control?.pause(reason, 'deploy');
    // Urgent: the cause is the last thing merged, and the next merge would deploy on top of it.
    await this.notifier.send(
      `⏸ ${reason}. Автоматика на паузе: новые анализы, расписания и работа с открытыми PR не стартуют. Разберитесь с релизом и нажмите /resume.`,
      { urgent: true },
    );

    return { prNumbers, paused: Boolean(this.control), duplicate: false };
  }

  // The automation was stopped by a release that did not come up. A later release that DID come up on the site this bridge runs on proves main
  // runs again (the failure was transient, or a newer commit fixed it), and the reason for the pause is gone: leaving it on would keep the
  // automation stopped for days over a problem nobody has any more. Only a pause set by a deploy is cleared this way — one the owner set
  // (Telegram, the page) stays until the owner lifts it — and only by a release of this bridge's own site. Best effort: a broken switch
  // must not make the report fail.
  private async resumeAfterRecovery(
    report: DeployReport,
    site: string,
  ): Promise<void> {
    if (!this.control || !this.pausesFor(site)) return;

    try {
      const state = await this.control.state();

      if (!state.paused || state.pausedBy !== 'deploy') return;

      if (!(await this.control.resume())) return;

      await this.notifier.send(
        `▶️ Автоматика возобновлена: версия ${report.sha.slice(0, 7)} поднялась${site === DEFAULT_DEPLOY_SITE ? '' : ` на площадке ${site}`}. Пауза стояла из-за релиза, который не поднялся: ${state.reason ?? 'причина не записана'}. Нужна пауза — /pause.`,
      );
    } catch (error) {
      this.logger.warn(
        `Could not lift the deploy pause after ${report.sha.slice(0, 7)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // Does a failed release at `site` stop the automation? Yes at the site this bridge runs on. A bridge with no SITE_ID (`single`, one site, nothing
  // to tell apart) and a bridge that cannot be asked keep the behaviour from before the field existed: every failure pauses.
  private pausesFor(site: string): boolean {
    const own = this.leader?.site();

    return !own || own === 'single' || own === site;
  }

  // Best effort: a GitHub that cannot be asked gives an empty list, and the report is still stored and still pauses.
  private async pullRequestsIn(report: DeployReport): Promise<number[]> {
    if (!this.github.isReady()) return [];

    try {
      const subjects = await withinMs(
        this.github.commitSubjects(report.previousSha, report.sha),
        COMMIT_LOOKUP_MS,
      );

      return prNumbersFromSubjects(subjects);
    } catch (error) {
      this.logger.warn(
        `Could not list the commits of ${report.sha.slice(0, 7)}: ${error instanceof Error ? error.message : String(error)}`,
      );

      return [];
    }
  }
}
