import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThan, Not, Repository } from 'typeorm';

import { GithubApiService } from '../loop/github-api.service';
import { Job } from '../worker/entities/job.entity';
import {
  type FirstCi,
  ImproveOutcome,
} from './entities/improve-outcome.entity';
import { ImproveRun, ImproveRunStatus } from './entities/improve-run.entity';
import { isStepUp } from './escalation';
import type { AnalysisResult, DeclineReason } from './improve-shared';
import {
  type ClosedFigures,
  type ClosedPrView,
  type ProposalFigures,
  type ProposalRow,
  summarizeClosed,
  summarizeProposals,
} from './proposal-stats';
import { type CostView, summarizeCost } from './cost';
import { type FailuresView, summarizeFailures } from './failures';
import { buildModelCards, type ModelCards } from './model-cards';
import {
  needsRefresh,
  type OutcomeRow,
  type QualityView,
  revertedPrNumbers,
  summarizeQuality,
} from './quality';
import { LeaderOnly } from '../leader/leader-only.decorator';

const SYNC_EVERY_MS = 30 * 60_000;
// Each pull request costs two or three GitHub calls; the backlog drains over several syncs instead of one burst.
const PER_SYNC = 40;
const STALE_AFTER_MS = 15 * 60_000;

export interface QualitySyncResult {
  checked: number;
  remaining: number;
}

// A5: what the owner does with the proposals of the analysis, and why they close pull requests unmerged.
export interface ProposalsView {
  days: number;
  proposals: ProposalFigures;
  closed: ClosedFigures;
}

@Injectable()
export class ImproveQualityService {
  private readonly logger = new Logger(ImproveQualityService.name);
  private syncing = false;
  private lastSyncAt = 0;

  constructor(
    @InjectRepository(ImproveRun)
    private readonly runs: Repository<ImproveRun>,
    @InjectRepository(ImproveOutcome)
    private readonly outcomes: Repository<ImproveOutcome>,
    @InjectRepository(Job)
    private readonly jobs: Repository<Job>,
    private readonly github: GithubApiService,
  ) {}

  // The figures. A sync that is overdue is started in the background, so the page is never held up by GitHub and still gets better on its own.
  async summary(userId: number, days: number): Promise<QualityView> {
    if (Date.now() - this.lastSyncAt > STALE_AFTER_MS) {
      void this.sync(userId).catch((error: unknown) =>
        this.logger.warn(
          `Quality sync failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }

    const rows = await this.outcomes.find({ where: { userId } });
    const view = summarizeQuality(rows as OutcomeRow[], days);

    // The step-ups that did not end in a pull request leave no outcome row, so they are counted from the runs.
    const since = new Date(Date.now() - days * 24 * 60 * 60_000);
    const stepUps = await this.runs.find({
      where: {
        userId,
        escalatedFromRunId: Not(IsNull()),
        createdAt: MoreThan(since),
      },
    });

    view.escalation.started = stepUps.length;
    view.escalation.endedWithoutPr = stepUps.filter(
      (run) =>
        run.kind === 'issue' &&
        [
          ImproveRunStatus.Failed,
          ImproveRunStatus.NoChanges,
          ImproveRunStatus.Cancelled,
        ].includes(run.status),
    ).length;

    return view;
  }

  // A5: the proposals of the analysis runs of the period (accepted, declined with a reason, waiting) and the pull requests closed without a merge.
  async proposals(userId: number, days: number): Promise<ProposalsView> {
    const since = new Date(Date.now() - days * 24 * 60 * 60_000);
    const analyses = await this.runs.find({
      where: {
        userId,
        kind: 'analysis',
        status: ImproveRunStatus.Analyzed,
        createdAt: MoreThan(since),
      },
      select: { result: true },
    });
    const items = analyses.flatMap((analysis) => {
      try {
        const parsed = JSON.parse(analysis.result ?? '{}') as AnalysisResult;

        return Array.isArray(parsed.items)
          ? (parsed.items as ProposalRow[])
          : [];
      } catch {
        return [];
      }
    });

    // Closed without a merge; one that was closed before the date was recorded still counts (its date is unknown, not old).
    const closed = await this.outcomes.find({
      where: [
        { userId, state: 'closed', closedAt: MoreThan(since) },
        { userId, state: 'closed', closedAt: IsNull() },
      ],
    });
    const titles = new Map<number, string>();

    if (closed.length > 0) {
      const sources = await this.runs.find({
        where: { id: In(closed.map((row) => row.runId)) },
        select: { id: true, issueTitle: true },
      });

      for (const source of sources) titles.set(source.id, source.issueTitle);
    }

    return {
      days,
      proposals: summarizeProposals(items),
      closed: summarizeClosed(
        closed.map((row) => ({
          prNumber: row.prNumber,
          title: titles.get(row.runId) ?? `PR #${row.prNumber}`,
          closedAt: row.closedAt,
          closeReason: row.closeReason,
        })),
      ),
    };
  }

  // Why runs fail: every failed run of the period sorted into a cause the owner can act on (failures.ts), with the newest examples and the failure rate per model.
  async failures(userId: number, days: number): Promise<FailuresView> {
    const since = new Date(Date.now() - days * 24 * 60 * 60_000);
    const rows = await this.runs.find({
      where: { userId, createdAt: MoreThan(since) },
      select: {
        id: true,
        kind: true,
        issueNumber: true,
        model: true,
        status: true,
        error: true,
        createdAt: true,
      },
      order: { createdAt: 'DESC' },
    });

    return summarizeFailures(rows, days);
  }

  // What the runs of the period cost (the worker job's own figure), by kind, model, week and failure cause, and how much of it was spent on runs that
  // ended with nothing — the number the quality tab was missing.
  async cost(userId: number, days: number): Promise<CostView> {
    const since = new Date(Date.now() - days * 24 * 60 * 60_000);
    const rows = await this.runs.find({
      where: { userId, createdAt: MoreThan(since) },
      select: {
        id: true,
        kind: true,
        issueNumber: true,
        model: true,
        status: true,
        error: true,
        jobId: true,
        createdAt: true,
      },
    });
    const jobIds = rows
      .map((row) => row.jobId)
      .filter((id): id is number => id !== null);
    const costs = new Map<number, number>();

    // In slices: a period of a year may hold thousands of jobs, and one IN list that long is slow and may hit the driver's parameter limit.
    for (let start = 0; start < jobIds.length; start += 500) {
      const jobs = await this.jobs.find({
        where: { id: In(jobIds.slice(start, start + 500)) },
        select: { id: true, usage: true },
      });

      for (const job of jobs) {
        if (typeof job.usage?.costUsd === 'number') {
          costs.set(job.id, job.usage.costUsd);
        }
      }
    }

    return summarizeCost(
      rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        issueNumber: row.issueNumber,
        model: row.model,
        status: row.status,
        error: row.error,
        createdAt: row.createdAt,
        costUsd: row.jobId !== null ? (costs.get(row.jobId) ?? null) : null,
      })),
      days,
    );
  }

  // A5: the owner says why a pull request was closed without a merge (or takes it back with `null`). Only a closed one has a reason to give.
  async setCloseReason(
    userId: number,
    prNumber: number,
    reason: DeclineReason | null,
  ): Promise<ClosedPrView> {
    const outcome = await this.outcomes.findOne({
      where: { userId, prNumber },
    });

    if (!outcome) throw new NotFoundException('Pull request not found');

    if (outcome.state !== 'closed') {
      throw new ConflictException(
        'Причину можно назвать только у закрытого без слияния PR',
      );
    }

    outcome.closeReason = reason;
    await this.outcomes.save(outcome);

    const source = await this.runs.findOne({
      where: { id: outcome.runId },
      select: { id: true, issueTitle: true },
    });

    return {
      prNumber,
      title: source?.issueTitle ?? `PR #${prNumber}`,
      closedAt: outcome.closedAt ? outcome.closedAt.toISOString() : null,
      reason,
    };
  }

  // A10: what each model closes at each tier, and what that says about the router's table (advice only — see model-cards.ts).
  async modelCards(
    userId: number,
    days: number,
    tierModels: Record<number, string>,
  ): Promise<ModelCards> {
    const rows = await this.outcomes.find({ where: { userId } });

    return buildModelCards(rows as OutcomeRow[], tierModels, days);
  }

  @Interval(SYNC_EVERY_MS)
  @LeaderOnly()
  async tick(): Promise<void> {
    if (!this.github.isConfigured()) return;

    try {
      const users = await this.runs
        .createQueryBuilder('run')
        .select('DISTINCT run.userId', 'userId')
        .where('run.prNumber IS NOT NULL')
        .getRawMany<{ userId: number }>();

      for (const { userId } of users) await this.sync(Number(userId));
    } catch (error) {
      this.logger.warn(
        `Quality sync failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // Looks at the pull requests whose outcome can still change (never-seen ones, open ones, ones merged in the last week), at most PER_SYNC of them.
  async sync(userId: number, now = new Date()): Promise<QualitySyncResult> {
    if (!this.github.isConfigured() || this.syncing) {
      return { checked: 0, remaining: 0 };
    }

    this.syncing = true;

    try {
      const runs = await this.runs.find({
        where: { userId, prNumber: Not(IsNull()) },
        order: { id: 'ASC' },
      });
      const byPr = new Map<number, ImproveRun[]>();

      for (const run of runs) {
        const prNumber = run.prNumber as number;

        byPr.set(prNumber, [...(byPr.get(prNumber) ?? []), run]);
      }

      const known = new Map(
        (await this.outcomes.find({ where: { userId } })).map((row) => [
          row.prNumber,
          row,
        ]),
      );
      // Never-seen first (so a new pull request shows up at once), then the oldest check.
      const todo = [...byPr.keys()]
        .filter((pr) => {
          const row = known.get(pr);

          return !row || needsRefresh(row, now);
        })
        .sort(
          (a, b) =>
            (known.get(a)?.checkedAt.getTime() ?? 0) -
            (known.get(b)?.checkedAt.getTime() ?? 0),
        );
      const batch = todo.slice(0, PER_SYNC);
      let reverted: Set<number> | null = null;
      let checked = 0;

      for (const prNumber of batch) {
        try {
          reverted ??= revertedPrNumbers(
            await this.github.recentMergedTitles(100),
          );
          await this.refresh(
            userId,
            prNumber,
            byPr.get(prNumber) as ImproveRun[],
            known.get(prNumber) ?? null,
            reverted,
            now,
          );
          checked += 1;
        } catch (error) {
          this.logger.warn(
            `Quality: PR #${prNumber} not read: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      this.lastSyncAt = Date.now();

      return { checked, remaining: Math.max(0, todo.length - batch.length) };
    } finally {
      this.syncing = false;
    }
  }

  private async refresh(
    userId: number,
    prNumber: number,
    runs: ImproveRun[],
    existing: ImproveOutcome | null,
    reverted: Set<number>,
    now: Date,
  ): Promise<void> {
    const root = runs.find((run) => run.kind === 'issue') ?? runs[0];
    const times = await this.github.pullTimes(prNumber);
    let firstCi: FirstCi | null = existing?.firstCi ?? null;

    if (firstCi === null) {
      const sha = await this.github.firstCommitSha(prNumber);
      const state = sha ? await this.github.ciState(sha) : 'none';

      // A run that is still going says nothing yet; it is asked again at the next sync.
      firstCi = state === 'pending' ? null : state;
    }

    // A9: the run this work was the step up after. For a failed issue run it has no pull request, so it is not among `runs`, but what it cost is
    // part of what this pull request cost.
    const stepUp = runs.find(isStepUp);
    const origin = stepUp
      ? (runs.find((run) => run.id === stepUp.escalatedFromRunId) ??
        (await this.runs.findOne({
          where: { id: stepUp.escalatedFromRunId as number },
        })))
      : null;
    const costed = origin && !runs.includes(origin) ? [...runs, origin] : runs;
    const jobIds = costed
      .map((run) => run.jobId)
      .filter((id): id is number => id !== null);
    const jobs = jobIds.length
      ? await this.jobs.find({ where: { id: In(jobIds) } })
      : [];
    const costs = jobs
      .map((job) => job.usage?.costUsd)
      .filter((cost): cost is number => typeof cost === 'number');

    const seconds = jobs
      .filter((job) => job.startedAt && job.finishedAt)
      .map(
        (job) =>
          ((job.finishedAt as Date).getTime() -
            (job.startedAt as Date).getTime()) /
          1000,
      )
      .filter((value) => value >= 0);

    await this.outcomes.upsert(
      {
        userId,
        prNumber,
        runId: root.id,
        model: root.model,
        tier: root.routing?.tier ?? null,
        state: times.merged ? 'merged' : times.open ? 'open' : 'closed',
        firstCi,
        // The step-up repair is counted as an escalation, not as one more automatic repair.
        ciRepairs: runs.filter(
          (run) =>
            run.kind === 'repair' && run.trigger === 'ci' && !isStepUp(run),
        ).length,
        escalatedFrom: origin?.model ?? null,
        costUsd: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
        workSeconds: seconds.length
          ? Math.round(seconds.reduce((a, b) => a + b, 0))
          : null,
        openedAt: new Date(times.createdAt),
        mergedAt: times.mergedAt ? new Date(times.mergedAt) : null,
        closedAt: times.closedAt ? new Date(times.closedAt) : null,
        reverted: reverted.has(prNumber),
        checkedAt: now,
      },
      ['userId', 'prNumber'],
    );
  }
}
