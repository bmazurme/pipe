import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, IsNull, MoreThan, Not, Raw, Repository } from 'typeorm';

import { BoardsService } from '../boards/boards.service';
import {
  ImproveRun,
  ImproveRunStatus,
} from '../improve/entities/improve-run.entity';
import { GithubApiService } from '../loop/github-api.service';
import { LoopControlService } from '../loop/loop-control.service';
import { QuestionsService } from '../questions/questions.service';
import { StoredFile } from '../storage/entities/stored-file.entity';
import { Job, JobStatus } from '../worker/entities/job.entity';
import { Worker } from '../worker/entities/worker.entity';
import { isWorkerOnline } from '../worker/worker-online';
import {
  buildInbox,
  sortInbox,
  InboxFacts,
  InboxItem,
  InboxPull,
  InboxUnpulledResult,
  InboxWorker,
} from './inbox';
import { InboxSources } from './inbox-sources';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PULLS = 10;
const MAX_FAILED_JOBS = 20;
const MAX_UNPULLED_RESULTS = 20;
// A result younger than this is probably about to be pulled; older than a week is Storage retention's business.
const RESULT_GRACE_MS = 30 * 60 * 1000;
const RESULT_WINDOW_MS = 7 * DAY_MS;
const GITLAB_TASK_KEY = /^\d+:\d+$/;
// GitHub is asked live for each open PR; the answer is reused briefly so a page that refreshes every half minute costs one round of calls.
const PULL_CACHE_MS = 60_000;
// A slow GitHub must not hold the whole inbox: past this a PR is shown as unknown, and the lookup still fills the cache when it settles.
const PULL_DEADLINE_MS = 3_000;
// A failed or timed-out lookup is remembered for less, so a down GitHub is asked once per window instead of on every poll.
const PULL_FAILURE_CACHE_MS = 15_000;
// An expired entry is still served (and refreshed in the background) up to this age; older ones are waited for.
const STALE_MAX_MS = 10 * 60_000;

const SOURCE_LABELS = {
  pulls: 'GitHub',
  questions: 'вопросы',
  boards: 'платы',
  workers: 'воркеры',
  jobs: 'запуски',
  results: 'результаты',
  'loop control': 'автоматика',
} as const;

interface CachedPull {
  at: number;
  ci: InboxPull['ci'];
  open: boolean;
  ttl: number;
}

// Resolves to undefined if `promise` has not settled within `ms`; the promise itself keeps running.
async function withDeadline<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
  });

  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);
  private readonly pullCache = new Map<number, CachedPull>();
  private readonly inFlight = new Map<number, Promise<CachedPull>>();

  constructor(
    @InjectRepository(ImproveRun)
    private readonly runs: Repository<ImproveRun>,
    @InjectRepository(Job)
    private readonly jobs: Repository<Job>,
    @InjectRepository(Worker)
    private readonly workers: Repository<Worker>,
    private readonly questions: QuestionsService,
    private readonly boards: BoardsService,
    private readonly github: GithubApiService,
    @Optional() private readonly control?: LoopControlService,
    @Optional()
    @InjectRepository(StoredFile)
    private readonly files?: Repository<StoredFile>,
    // Items other modules registered (Income); the Inbox imports none of them.
    @Optional() private readonly registered?: InboxSources,
  ) {}

  async list(userId: number, now = new Date()): Promise<InboxItem[]> {
    const unavailable: string[] = [];
    // Each source fails on its own: a GitHub outage must not hide the unanswered questions.
    const moduleItems = this.moduleItems(userId, now, unavailable);
    const [pulls, cards, boards, workers, failedJobs, pause, unpulledResults] =
      await Promise.all([
        this.safe(unavailable, 'pulls', () => this.pulls(userId, now), []),
        this.safe(
          unavailable,
          'questions',
          () => this.questions.listCards(userId, false),
          [],
        ),
        this.safe(unavailable, 'boards', () => this.boards.list(userId), []),
        this.safe(
          unavailable,
          'workers',
          () => this.workerFacts(userId, now),
          [],
        ),
        this.safe(unavailable, 'jobs', () => this.failedJobs(userId, now), []),
        this.safe(
          unavailable,
          'loop control',
          async () => this.control?.state() ?? null,
          null,
        ),
        this.safe(
          unavailable,
          'results',
          () => this.unpulledResults(userId, now),
          [],
        ),
      ]);
    // Before the facts are built: a module that failed is named in «unavailable».
    const fromModules = await moduleItems;
    const open = cards.filter((card) => card.openCount > 0);
    const facts: InboxFacts = {
      loopPause: pause?.paused
        ? { reason: pause.reason, by: pause.pausedBy, since: pause.pausedAt }
        : null,
      pulls,
      openQuestions: open.reduce((sum, card) => sum + card.openCount, 0),
      openQuestionCards: open.length,
      oldestQuestionAt:
        open
          .flatMap((card) =>
            card.questions
              .filter((question) => !question.resolved)
              .map((question) => new Date(question.createdAt).toISOString()),
          )
          .sort()[0] ?? null,
      boards: boards.map((board) => ({
        host: board.host,
        online: board.online,
        reportedAt: new Date(board.reportedAt).toISOString(),
        outdated: board.outdated,
        updatable: board.updatable,
        warnings: (board as unknown as { warnings?: string[] }).warnings ?? [],
      })),
      workers,
      failedJobs,
      unpulledResults,
      unavailable,
      now,
    };

    return fromModules.length > 0
      ? sortInbox([...buildInbox(facts), ...fromModules])
      : buildInbox(facts);
  }

  // Each registered source on its own: one that throws is named among the unavailable ones and costs only its own items.
  private async moduleItems(
    userId: number,
    now: Date,
    unavailable: string[],
  ): Promise<InboxItem[]> {
    const sources = this.registered?.list() ?? [];
    const lists = await Promise.all(
      sources.map(async (source) => {
        try {
          return (await source.items(userId, now)).map((item): InboxItem => ({
            ...item,
            id: `${source.name}:${item.id}`,
            kind: 'module',
          }));
        } catch (error) {
          this.logger.warn(
            `Inbox source «${source.name}» failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          unavailable.push(source.name);

          return [];
        }
      }),
    );

    return lists.flat();
  }

  private async safe<T>(
    unavailable: string[],
    what: keyof typeof SOURCE_LABELS,
    run: () => Promise<T>,
    fallback: T,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      this.logger.warn(
        `Inbox: ${what} unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );

      unavailable.push(SOURCE_LABELS[what]);

      return fallback;
    }
  }

  // The open pull requests Improve made. CI state comes from GitHub (cached for a minute); a PR that was merged or closed meanwhile is dropped.
  private async pulls(userId: number, now: Date): Promise<InboxPull[]> {
    const runs = await this.runs.find({
      where: {
        userId,
        kind: 'issue',
        status: ImproveRunStatus.PrOpen,
        prNumber: Not(IsNull()),
      },
      // `result` is the whole analysis JSON; the inbox only needs the PR fields.
      select: {
        id: true,
        prNumber: true,
        issueTitle: true,
        prUrl: true,
        finishedAt: true,
        createdAt: true,
      },
      order: { id: 'DESC' },
      take: MAX_PULLS,
    });
    const pulls = await Promise.all(
      runs.map(async (run): Promise<InboxPull | null> => {
        const number = run.prNumber as number;
        const base = {
          number,
          title: run.issueTitle,
          url: run.prUrl,
          openedAt: (run.finishedAt ?? run.createdAt)?.toISOString() ?? null,
        };

        if (!this.github.isReady()) return { ...base, ci: 'unknown' };

        const cached = this.pullCache.get(number);

        if (cached && now.getTime() - cached.at < cached.ttl) {
          return cached.open ? { ...base, ci: cached.ci } : null;
        }

        // Expired but not too old: answer from it now, refresh in the background.
        if (cached && now.getTime() - cached.at < STALE_MAX_MS) {
          void this.startLookup(number, now.getTime());

          return cached.open ? { ...base, ci: cached.ci } : null;
        }

        const pull = await withDeadline(
          this.startLookup(number, now.getTime()),
          PULL_DEADLINE_MS,
        );

        if (!pull) {
          this.cacheFailure(number, now.getTime());

          return { ...base, ci: 'unknown' };
        }

        return pull.open ? { ...base, ci: pull.ci } : null;
      }),
    );

    return pulls.filter((pull): pull is InboxPull => pull !== null);
  }

  // At most one lookup per PR runs at a time; concurrent callers share it.
  private startLookup(number: number, at: number): Promise<CachedPull> {
    const running = this.inFlight.get(number);

    if (running) return running;

    const lookup = this.lookupPull(number, at).finally(() => {
      this.inFlight.delete(number);
    });

    this.inFlight.set(number, lookup);

    return lookup;
  }

  // Never rejects: a failure is cached briefly as an unknown state, the same as a timeout.
  private async lookupPull(number: number, at: number): Promise<CachedPull> {
    try {
      const pull = await this.github.getPull(number);
      const open = pull.state === 'open' && !pull.merged;
      const ci = open ? await this.github.ciState(pull.headSha) : 'none';
      const entry: CachedPull = { at, ci, open, ttl: PULL_CACHE_MS };

      this.pullCache.set(number, entry);

      return entry;
    } catch {
      return this.cacheFailure(number, at);
    }
  }

  private cacheFailure(number: number, at: number): CachedPull {
    const entry: CachedPull = {
      at,
      ci: 'unknown',
      open: true,
      ttl: PULL_FAILURE_CACHE_MS,
    };

    this.pullCache.set(number, entry);

    return entry;
  }

  private async workerFacts(userId: number, now: Date): Promise<InboxWorker[]> {
    const rows = await this.workers.find({ where: { userId } });

    return rows.map((worker) => {
      const limits = worker.claudeLimits;
      // A window whose reset time has passed is no longer a problem, whatever the old snapshot says.
      const live = Object.values(limits?.windows ?? {}).filter(
        (window) =>
          window.resetsAt === null || window.resetsAt * 1000 > now.getTime(),
      );

      return {
        name: worker.name,
        enabled: worker.enabled,
        online: isWorkerOnline(worker.lastSeenAt, now.getTime()),
        lastSeenAt: worker.lastSeenAt?.toISOString() ?? null,
        limitUtilization: live.length
          ? Math.max(...live.map((window) => window.utilization))
          : null,
        limitStatus:
          limits?.status === 'rejected' && live.length > 0 ? 'rejected' : null,
      };
    });
  }

  // Failed in the last day and not since followed by a success for the same task — a retry that worked is not news.
  private async failedJobs(userId: number, now: Date) {
    const since = new Date(now.getTime() - DAY_MS);
    const failed = await this.jobs.find({
      where: { userId, status: JobStatus.Failed, updatedAt: MoreThan(since) },
      // `logs` and the encrypted context are large (and decrypted on read): load only what the inbox shows.
      select: {
        id: true,
        taskKey: true,
        model: true,
        errorMessage: true,
        updatedAt: true,
        createdAt: true,
      },
      order: { updatedAt: 'DESC' },
      take: MAX_FAILED_JOBS,
    });
    const keys = [
      ...new Set(failed.map((job) => job.taskKey).filter(Boolean)),
    ] as string[];
    const recovered = keys.length
      ? await this.jobs.find({
          where: {
            userId,
            status: JobStatus.Succeeded,
            taskKey: In(keys),
            updatedAt: MoreThan(since),
          },
          select: { id: true, taskKey: true, updatedAt: true },
        })
      : [];
    // A retry (automatic or manual) that is still queued or running: the decision is already made.
    const rerunning = keys.length
      ? await this.jobs.find({
          where: {
            userId,
            status: In([
              JobStatus.Queued,
              JobStatus.Claimed,
              JobStatus.Running,
            ]),
            taskKey: In(keys),
          },
          select: { id: true, taskKey: true, createdAt: true },
        })
      : [];

    return failed
      .filter(
        (job) =>
          !recovered.some(
            (ok) => ok.taskKey === job.taskKey && ok.updatedAt > job.updatedAt,
          ) &&
          !rerunning.some(
            (next) =>
              next.taskKey === job.taskKey && next.createdAt > job.createdAt,
          ),
      )
      .map((job) => ({
        id: job.id,
        taskKey: job.taskKey ?? null,
        model: job.model,
        error: job.errorMessage,
        at: job.updatedAt.toISOString(),
      }));
  }

  // Succeeded GitLab-issue jobs whose result parcel is still in Storage: Storage deletes a file once it is downloaded, so a surviving row means nobody pulled it.
  async unpulledResults(
    userId: number,
    now: Date,
  ): Promise<InboxUnpulledResult[]> {
    if (!this.files) return [];

    const jobs = await this.jobs.find({
      where: {
        userId,
        status: JobStatus.Succeeded,
        resultFileId: Not(IsNull()),
        finishedAt: Between(
          new Date(now.getTime() - RESULT_WINDOW_MS),
          new Date(now.getTime() - RESULT_GRACE_MS),
        ),
        taskKey: Raw((alias) => `${alias} ~ '^[0-9]+:[0-9]+$'`),
      },
      select: {
        id: true,
        taskKey: true,
        model: true,
        finishedAt: true,
        resultFileId: true,
      },
      order: { id: 'DESC' },
      take: MAX_UNPULLED_RESULTS,
    });
    const candidates = jobs.filter(
      (job) =>
        job.resultFileId !== null &&
        job.finishedAt !== null &&
        job.taskKey !== null &&
        GITLAB_TASK_KEY.test(job.taskKey),
    );

    if (candidates.length === 0) return [];

    const existing = await this.files.find({
      where: {
        userId,
        id: In(candidates.map((job) => job.resultFileId as number)),
      },
      select: { id: true },
    });
    const alive = new Set(existing.map((file) => file.id));

    return candidates
      .filter((job) => alive.has(job.resultFileId as number))
      .map((job) => ({
        id: job.id,
        taskKey: job.taskKey as string,
        model: job.model,
        finishedAt: (job.finishedAt as Date).toISOString(),
      }));
  }
}
