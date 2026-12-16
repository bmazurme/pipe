import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
  NotFoundException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';

import {
  message,
  PREPARE_ABANDONED_ERROR,
  preparingStaleMs,
  isClaudeModelName,
  requireLabModel,
  requireReviewModel,
} from '../improve/improve-shared';
import { readZipball } from '../common/zip';
import { launchIssueJob } from '../improve/issue-job';
import { SharedAsyncCache } from '../common/shared-async-cache';
import { ContextService } from '../context/context.service';
import { FactSourcesService } from '../facts/fact-sources.service';
import { StorageService } from '../storage/storage.service';
import { WORKER_CAPABILITY_LABEL } from '../worker/capabilities';
import { JobStatus } from '../worker/entities/job.entity';
import { JobStatusRow, WorkerService } from '../worker/worker.service';
import {
  ACTIVE_LAB_RUN_STATUSES,
  LabRun,
  LabRunStatus,
  LabTrigger,
} from './entities/lab-run.entity';
import {
  describeGithubError,
  downloadRepoZip,
  githubFor,
  isValidBranch,
  readStep,
  ZIP_TOTAL_MS,
} from './lab-github';
import { LabProject } from './entities/lab-project.entity';
import { RouterService } from '../router/router.service';
import { requiredCapabilityOf, type LabExecutor } from './lab-executor';
import { LabProjectsService } from './lab-projects.service';
import { LabPublishService } from './lab-publish.service';
import {
  labEnvironment,
  labZipFilter,
  parcelEntries,
  LabSnapshot,
  selectLabSnapshot,
  taskWithSkipped,
} from './lab-result';
import { LeaderOnly } from '../leader/leader-only.decorator';

const ADVANCE_EVERY_MS = 15_000;
// A run claimed for publishing and untouched this long was lost to a restart.
const PUBLISHING_STALE_MS = 10 * 60_000;
// Same lifetime and bound as Improve's handoff cache.
const SNAPSHOT_CACHE_TTL_MS = 10 * 60 * 1000;
const SNAPSHOT_CACHE_SIZE = 2;
// A run still preparing after the longest possible download plus a margin was lost to a restart.
const PREPARING_STALE_MS = preparingStaleMs(ZIP_TOTAL_MS);
// How many open pull requests one "Проверить PR" asks GitHub about, newest first.
// GitHub reads in flight at once during a refresh.
const PR_REFRESH_CONCURRENCY = 4;
const PR_REFRESH_LIMIT = 20;

export type LabPrRefresh = {
  checked: number;
  merged: number;
  closed: number;
  failed: number;
};

// Kept here so callers of the run service need not know where publishing lives.
export { isBlocked } from './lab-publish.service';

export type LabStartInput = {
  projectId: number;
  task: string;
  model: string;
  // The model that checks the result (worker/src/review.ts); null/absent = no check.
  reviewModel?: string | null;
  contextId?: number | null;
  // A branch other than the project's own, for this run only.
  baseBranch?: string;
  // Where to run: any worker (default) or one set up for Fusion 360.
  executor?: LabExecutor;
  // A run (of this project, with its pull request open) whose PR branch this one adds a commit to.
  followUpOf?: number;
  // The repository issue the task came from; the run's pull request closes it.
  sourceIssueNumber?: number;
};

export function titleOf(task: string): string {
  const line = task.trim().split('\n')[0].trim();

  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

@Injectable()
export class LabRunsService {
  private readonly logger = new Logger(LabRunsService.name);
  private advancing = false;
  // Recent repo snapshots and the ones being built right now, so consecutive or concurrent
  // starts on one project + base SHA download the repository once.
  private readonly snapshots = new SharedAsyncCache<LabSnapshot>({
    ttlMs: SNAPSHOT_CACHE_TTL_MS,
    maxEntries: SNAPSHOT_CACHE_SIZE,
  });

  constructor(
    @InjectRepository(LabRun)
    private readonly runs: Repository<LabRun>,
    private readonly projects: LabProjectsService,
    private readonly workers: WorkerService,
    private readonly storage: StorageService,
    private readonly contexts: ContextService,
    private readonly publisher: LabPublishService,
    private readonly router: RouterService,
    @Optional() private readonly facts?: FactSourcesService,
  ) {}

  list(userId: number, limit = 50, projectId?: number): Promise<LabRun[]> {
    return this.runs.find({
      where: projectId === undefined ? { userId } : { userId, projectId },
      order: { id: 'DESC' },
      take: limit,
    });
  }

  // The base branch and its head, when the head is the very commit the schedule's latest run worked on; null otherwise
  // (no previous run, a new commit, or GitHub did not answer — a skipped night is never worth a missed one).
  async unchangedSinceLastRun(
    userId: number,
    projectId: number,
    scheduleId: number,
  ): Promise<{ branch: string; sha: string } | null> {
    try {
      const last = await this.runs.findOne({
        where: { scheduleId, projectId, userId },
        order: { id: 'DESC' },
      });

      if (!last?.baseSha) return null;

      const project = await this.projects.findOwned(projectId, userId);
      const sha = await githubFor(project).getBranchSha(project.baseBranch);

      return sha === last.baseSha ? { branch: project.baseBranch, sha } : null;
    } catch {
      return null;
    }
  }

  // Answers as soon as the run is recorded: the slow part goes on in the background, and its
  // outcome lands on the run row itself (Queued, or Failed with the step message).
  async start(
    userId: number,
    input: LabStartInput,
    trigger: LabTrigger = 'manual',
    scheduleId: number | null = null,
  ): Promise<LabRun> {
    const { run, prepared } = await this.launch(
      userId,
      input,
      trigger,
      scheduleId,
    );

    prepared.catch((error) =>
      this.logger.warn(
        `Lab run ${run.id} could not be prepared: ${message(error)}`,
      ),
    );

    return run;
  }

  // Validation errors and the Preparing row come before this resolves; `prepared` settles once the
  // job is queued, or rejects after the run has been marked failed.
  async launch(
    userId: number,
    input: LabStartInput,
    trigger: LabTrigger = 'manual',
    scheduleId: number | null = null,
  ): Promise<{ run: LabRun; prepared: Promise<LabRun> }> {
    requireLabModel(input.model);
    if (input.reviewModel) requireReviewModel(input.reviewModel);

    const project = await this.projects.findOwned(input.projectId, userId);

    if (!isValidBranch(input.baseBranch || project.baseBranch))
      throw new BadRequestException('Недопустимое имя ветки');

    if (!project.canWrite) {
      throw new BadRequestException(
        'Токен проекта не может писать в репозиторий — проверьте подключение',
      );
    }
    if (input.contextId) await this.contexts.findOwned(input.contextId, userId);

    const active = await this.runs.count({
      where: {
        projectId: project.id,
        task: input.task,
        status: In(ACTIVE_LAB_RUN_STATUSES),
      },
    });

    if (active > 0)
      throw new ConflictException('Эта задача в этом проекте уже выполняется');

    const executor = input.executor ?? 'any';
    const capability = requiredCapabilityOf(executor);

    // Fusion is driven from the model's shell (fusionctl); only the claude CLI has one.
    // ('auto' is the router's to decide: it keeps Fusion on a Claude model.)
    if (
      capability &&
      input.model !== 'auto' &&
      !isClaudeModelName(input.model)
    ) {
      throw new BadRequestException(
        `${WORKER_CAPABILITY_LABEL[capability]} требует модель Claude (Sonnet, Opus или Haiku) — ей нужна оболочка`,
      );
    }

    // Better a clear answer now than a run that waits for ever for a worker that does not exist.
    if (
      capability &&
      !(await this.workers.hasEnabledWorkerWith(userId, capability))
    ) {
      throw new BadRequestException(
        `Нет включённого worker с ${WORKER_CAPABILITY_LABEL[capability]} — добавьте его на странице Worker`,
      );
    }

    const title = titleOf(input.task);
    let baseBranch = input.baseBranch || project.baseBranch;
    let pr: Pick<LabRun, 'branch' | 'prNumber' | 'prUrl'> = {
      branch: null,
      prNumber: null,
      prUrl: null,
    };

    if (input.followUpOf) {
      const parent = await this.runs.findOne({
        where: { id: input.followUpOf, userId },
      });

      if (!parent)
        throw new NotFoundException('Запуск для доработки не найден');
      if (
        parent.projectId !== project.id ||
        parent.status !== LabRunStatus.PrOpen ||
        !parent.branch ||
        !parent.prNumber
      )
        throw new BadRequestException(
          'Доработать можно только запуск этого проекта с открытым PR',
        );
      baseBranch = parent.branch;
      pr = {
        branch: parent.branch,
        prNumber: parent.prNumber,
        prUrl: parent.prUrl,
      };
    }
    // Recorded before the slow part so that a second start (or the nightly tick) of the same task sees it as active.
    const run = await this.runs.save(
      this.runs.create({
        userId,
        projectId: project.id,
        repo: project.repo,
        scheduleId,
        trigger,
        title,
        task: input.task,
        model: input.model,
        reviewModel: input.reviewModel || null,
        status: LabRunStatus.Preparing,
        executor,
        jobId: null,
        baseBranch,
        sourceIssueNumber: input.sourceIssueNumber ?? null,
        ...pr,
      }),
    );

    return { run, prepared: this.prepare(run, project, input, baseBranch) };
  }

  // Snapshot of the base branch → parcel (the task is the manifest) → Storage → Worker job.
  private async prepare(
    run: LabRun,
    project: LabProject,
    input: LabStartInput,
    baseBranch: string,
  ): Promise<LabRun> {
    const { userId, title } = run;

    try {
      const github = githubFor(project);
      const baseSha = await readStep(`ветка ${baseBranch}`, () =>
        github.getBranchSha(baseBranch),
      );
      const snapshot = await this.snapshotFor(project, baseSha);
      const baseline = snapshot.baseline;
      // 'auto': the router says which model, and why (a few seconds of Haiku, or none when a rule decides by words).
      const { model, routing } = await this.router.resolve({
        userId,
        model: input.model,
        title,
        task: input.task,
        executor: run.executor,
      });

      if (routing) {
        run.model = model;
        run.routing = routing;
      }

      // What the task asks to know that the worker cannot read itself (A7): its public channels (YouTube, Instagram), the state of CI and of the
      // pull requests, the Claude plan limits, the boards/releases/backup — whichever the task's words call for.
      const factsText = await this.facts?.describeFor(userId, input.task);

      const { job } = await launchIssueJob(
        { storage: this.storage, workers: this.workers },
        {
          userId,
          files: parcelEntries(snapshot),
          task: {
            number: 'lab',
            title,
            body: `${taskWithSkipped(input.task, snapshot.skipped)}\n\n${factsText ? `${factsText}\n\n` : ''}${labEnvironment(project.repo, baseBranch)}`,
            repo: project.repo,
            baseBranch,
          },
          baseline,
          fileName: `lab-${project.id}.subscription.zip`,
          taskKey: `lab:${project.id}`,
          model,
          contextId: input.contextId,
          requiredCapability: requiredCapabilityOf(run.executor) ?? undefined,
          urgency: run.trigger === 'schedule' ? 'deferrable' : 'urgent',
          reviewModel: run.reviewModel,
        },
      );

      run.status = LabRunStatus.Queued;
      run.jobId = job.id;
      run.baseSha = baseSha;
      run.baseline = JSON.stringify(baseline);

      return await this.runs.save(run);
    } catch (error) {
      await this.runs
        .update(
          { id: run.id },
          {
            status: LabRunStatus.Failed,
            error: message(error),
            finishedAt: new Date(),
          },
        )
        .catch((updateError) =>
          this.logger.warn(
            `Lab run ${run.id} could not be marked failed: ${message(updateError)}`,
          ),
        );

      throw error;
    }
  }

  // The key carries updatedAt, so a changed token or branch never reuses an older download.
  private async snapshotFor(
    project: LabProject,
    baseSha: string,
  ): Promise<LabSnapshot> {
    const key = `${project.id}:${project.updatedAt?.getTime()}:${baseSha}`;

    return this.snapshots.get(key, async () => {
      const { accept, skipped } = labZipFilter();
      const files = await readZipball(
        await readStep('скачивание репозитория', () =>
          downloadRepoZip(project.repo, project.token, baseSha),
        ),
        accept,
      );

      return selectLabSnapshot(files, skipped);
    });
  }

  async cancel(id: number, userId: number): Promise<LabRun> {
    const run = await this.findOwned(id, userId);

    if (!ACTIVE_LAB_RUN_STATUSES.includes(run.status)) return run;
    if (run.status === LabRunStatus.Publishing) {
      throw new ConflictException(
        'Результат уже публикуется — остановить нельзя',
      );
    }

    const res = await this.runs.update(
      { id, status: In([LabRunStatus.Queued, LabRunStatus.Running]) },
      { status: LabRunStatus.Cancelled, finishedAt: new Date() },
    );

    if (res.affected === 1 && run.jobId)
      await this.workers.cancel(run.jobId, userId);

    return (await this.runs.findOne({ where: { id } })) ?? run;
  }

  // Asks GitHub what became of the caller's open pull requests and moves the merged or closed ones off pr_open.
  async refreshPrStates(userId: number): Promise<LabPrRefresh> {
    const result: LabPrRefresh = {
      checked: 0,
      merged: 0,
      closed: 0,
      failed: 0,
    };
    const open = await this.runs.find({
      where: {
        userId,
        status: LabRunStatus.PrOpen,
        prNumber: Not(IsNull()),
        projectId: Not(IsNull()),
      },
      order: { id: 'DESC' },
      take: PR_REFRESH_LIMIT,
    });
    const byProject = new Map<number, LabRun[]>();

    for (const run of open) {
      if (run.projectId === null || run.prNumber === null) continue;
      byProject.set(run.projectId, [
        ...(byProject.get(run.projectId) ?? []),
        run,
      ]);
    }

    const checks: Array<{
      run: LabRun;
      github: ReturnType<typeof githubFor>;
    }> = [];

    for (const [projectId, runs] of byProject) {
      // Disconnected in the meantime: there is no token left to ask GitHub with.
      const project = await this.projects
        .findOwned(projectId, userId)
        .catch(() => null);

      if (!project) continue;

      const github = githubFor(project);

      for (const run of runs) checks.push({ run, github });
    }

    const checkOne = async ({ run, github }: (typeof checks)[number]) => {
      let next: LabRunStatus | null;

      try {
        const pull = await github.getPull(run.prNumber!);

        next = pull.merged
          ? LabRunStatus.PrMerged
          : pull.state === 'closed'
            ? LabRunStatus.PrClosed
            : null;
        result.checked += 1;
      } catch (error) {
        result.failed += 1;
        this.logger.warn(
          `Lab run ${run.id}: PR #${run.prNumber} could not be read: ${describeGithubError(error)}`,
        );

        return;
      }

      if (!next) return;

      // Only from pr_open: a run that changed since it was loaded keeps its new status.
      const res = await this.runs.update(
        { id: run.id, userId, status: LabRunStatus.PrOpen },
        { status: next },
      );

      if (res.affected !== 1) return;
      if (next === LabRunStatus.PrMerged) result.merged += 1;
      else result.closed += 1;
    };

    let cursor = 0;
    const worker = async () => {
      while (cursor < checks.length) await checkOne(checks[cursor++]);
    };

    await Promise.all(
      Array.from(
        { length: Math.min(PR_REFRESH_CONCURRENCY, checks.length) },
        worker,
      ),
    );

    return result;
  }

  // A publish that failed after the worker had succeeded is repeated from the kept result — no new job.
  async retryPublish(id: number, userId: number): Promise<LabRun> {
    const run = await this.findOwned(id, userId);

    if (run.status !== LabRunStatus.Failed || !run.jobId) {
      throw new ConflictException(
        'Повторить публикацию можно только для запуска в статусе «ошибка»',
      );
    }

    const job = await this.workers.findOwned(run.jobId, userId);

    if (job.status !== JobStatus.Succeeded || !job.resultFileId) {
      throw new ConflictException('Задача worker не дала результата');
    }

    const claim = await this.runs.update(
      { id, status: LabRunStatus.Failed },
      { status: LabRunStatus.Publishing, error: null, finishedAt: null },
    );

    if (claim.affected !== 1)
      throw new ConflictException('Публикация уже повторяется');

    run.status = LabRunStatus.Publishing;
    await this.publisher.publish(run, job.resultFileId);

    return run;
  }

  @Interval(ADVANCE_EVERY_MS)
  @LeaderOnly()
  async advance(): Promise<void> {
    if (this.advancing) return;

    this.advancing = true;

    try {
      // A restart in the middle of publishing leaves the run claimed forever otherwise.
      await this.runs
        .createQueryBuilder()
        .update()
        .set({
          status: LabRunStatus.Failed,
          error: 'Публикация прервана перезапуском — повторите её',
          finishedAt: new Date(),
        })
        .where('status = :status AND "updatedAt" < :before', {
          status: LabRunStatus.Publishing,
          before: new Date(Date.now() - PUBLISHING_STALE_MS),
        })
        .execute();
      await this.runs
        .createQueryBuilder()
        .update()
        .set({
          status: LabRunStatus.Failed,
          error: PREPARE_ABANDONED_ERROR,
          finishedAt: new Date(),
        })
        .where('status = :status AND "updatedAt" < :before', {
          status: LabRunStatus.Preparing,
          before: new Date(Date.now() - PREPARING_STALE_MS),
        })
        .execute();

      const active = await this.runs.find({
        where: { status: In([LabRunStatus.Queued, LabRunStatus.Running]) },
      });
      const jobIds = active
        .map((run) => run.jobId)
        .filter((id): id is number => id !== null);

      if (jobIds.length === 0) return;

      const jobs = new Map(
        (await this.workers.findStatuses(jobIds)).map((job) => [job.id, job]),
      );

      for (const run of active) {
        await this.advanceOne(
          run,
          run.jobId ? jobs.get(run.jobId) : undefined,
        ).catch((error) =>
          this.logger.warn(
            `Lab run ${run.id} could not be advanced: ${message(error)}`,
          ),
        );
      }
    } finally {
      this.advancing = false;
    }
  }

  async advanceOne(run: LabRun, job: JobStatusRow | undefined): Promise<void> {
    if (!job || job.userId !== run.userId) {
      await this.publisher.finish(run, LabRunStatus.Failed, {
        error: 'Задача worker не найдена',
      });

      return;
    }

    if (job.status === JobStatus.Succeeded) {
      const claim = await this.runs.update(
        { id: run.id, status: In([LabRunStatus.Queued, LabRunStatus.Running]) },
        { status: LabRunStatus.Publishing },
      );

      if (claim.affected === 1) {
        run.status = LabRunStatus.Publishing;
        await this.publisher.publish(run, job.resultFileId);
      }

      return;
    }
    if (job.status === JobStatus.Failed) {
      // A worker restart already re-queued the job: follow the retry instead of reporting a false failure.
      const retry = (await this.workers.findRetriesOf([job.id])).get(job.id);

      if (retry && retry.userId === run.userId) {
        await this.runs.update(
          { id: run.id, status: run.status },
          {
            jobId: retry.id,
            status: LabRunStatus.Queued,
            error: null,
            finishedAt: null,
          },
        );

        return;
      }

      await this.publisher.finish(run, LabRunStatus.Failed, {
        error: job.errorMessage ?? 'Задача worker завершилась ошибкой',
      });
    } else if (job.status === JobStatus.Cancelled) {
      await this.publisher.finish(run, LabRunStatus.Cancelled, {
        note: 'Задача worker остановлена',
      });
    } else {
      const next =
        job.status === JobStatus.Running
          ? LabRunStatus.Running
          : LabRunStatus.Queued;

      if (run.status !== next) await this.runs.update(run.id, { status: next });
    }
  }

  private async findOwned(id: number, userId: number): Promise<LabRun> {
    const run = await this.runs.findOne({ where: { id, userId } });

    if (!run) throw new NotFoundException('Run not found');

    return run;
  }
}
