import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  In,
  IsNull,
  LessThan,
  MoreThan,
  Not,
  Repository,
} from 'typeorm';

import { SharedAsyncCache } from '../common/shared-async-cache';
import { AppLogService } from '../logs/app-log.service';
import { GithubApiService, IssueInfo } from '../loop/github-api.service';
import { MergeService } from '../loop/merge.service';
import { StorageService } from '../storage/storage.service';
import { NotifyService } from '../telegram/notify.service';
import { isTaskFailure } from './escalation';
import { JobStatus } from '../worker/entities/job.entity';
import { JobStatusRow, WorkerService } from '../worker/worker.service';
import {
  ACTIVE_RUN_STATUSES,
  ImproveRun,
  ImproveRunStatus,
  ImproveTrigger,
} from './entities/improve-run.entity';
import {
  DEFAULT_CATEGORIES,
  AnalysisCategory,
  BACKLOG_FILE,
  buildAnalysisPrompt,
  buildLogDigest,
  buildProposalDigest,
  categoryLabel,
  isCategory,
  parseBacklog,
  pickOnePerCategory,
  type PastProposalItem,
} from './analysis';
import { ImproveHandoffService } from './improve-handoff.service';
import { ImproveIssueFilingService } from './improve-issue-filing.service';
import { ImprovePublishService } from './improve-publish.service';
import {
  AnalysisResult,
  mapInBatches,
  IMPROVE_MODELS,
  message,
  PR_LABEL,
  PREPARE_ABANDONED_ERROR,
  preparingStaleMs,
  requireImproveModel,
} from './improve-shared';
import { withDefinitionOfDone } from './definition-of-done';
import {
  allAnswered,
  CLARIFY_MODEL,
  clarificationsSection,
  clarifyPrompt,
  shouldClarify,
} from './clarify';
import { ImproveOutcome } from './entities/improve-outcome.entity';
import { ImproveSettings } from './entities/improve-settings.entity';
import { QuestionsService } from '../questions/questions.service';
import { MAX_REPAIRS_PER_PR, prFixBody, repairBody } from './repair';
import { readResultParcel, utf8Text } from './parcel';
import {
  formatPlan,
  parsePlan,
  PLAN_FILE,
  PLAN_MODEL,
  PLAN_TRIGGERS,
  planPrompt,
  planSection,
  shouldPlan,
} from './plan';
import { TelegramCallbackRegistry } from '../loop/telegram-callbacks';
import { LeaderOnly } from '../leader/leader-only.decorator';

const LOG_DIGEST_DAYS = 7;
const LOG_DIGEST_ROWS = 300;
// How many past analysis runs' proposals are candidates for the digest, most recent first — bounded so a long
// history does not make every analysis slower; buildProposalDigest caps further, per direction.
const PROPOSAL_DIGEST_RUNS = 20;
export const ADVANCE_EVERY_MS = 15_000;
// How long after failing a run still follows a retry of its job from the Worker page.
const RETRY_FOLLOW_MS = 3 * 24 * 60 * 60 * 1000;
// A run claimed for publishing and untouched this long was lost to a restart.
const PUBLISHING_STALE_MS = 10 * 60_000;
// Upper bound for the handoff's repository snapshot step.
const IMPROVE_SNAPSHOT_TOTAL_MS = 10 * 60_000;
const PREPARING_STALE_MS = preparingStaleMs(IMPROVE_SNAPSHOT_TOTAL_MS);
const PUBLISH_ABANDONED_ERROR =
  'Публикация прервана (bridge перезапускался); запустите задачу заново';
export const AUTOSTART_MIN_AGE_SECONDS = 10;

// The loop run on bridge itself: pick a GitHub issue, hand the repository snapshot
// and the issue to a worker, and turn what comes back into a branch and a pull
// request — no reports, no developer machine. Merging stays where it always was
// (the loop's CI → Telegram → Merge flow); this only ever opens PRs.
const OPEN_ISSUES_TTL_MS = 60_000;
// How long the last good GitHub issue list is served when GitHub fails.
const OPEN_ISSUES_STALE_MS = 30 * 60_000;

@Injectable()
export class ImproveService implements OnModuleInit {
  private readonly logger = new Logger(ImproveService.name);
  private advancing = false;
  // Keys of starts in flight ('analysis', `issue:${n}`, `pr:${n}`). The DB check for an
  // active run happens long before the run row is saved, so concurrent starts
  // would all pass it. In-process only: this relies on a single bridge replica.
  private readonly starting = new Set<string>();

  constructor(
    @InjectRepository(ImproveRun)
    private readonly runs: Repository<ImproveRun>,
    private readonly github: GithubApiService,
    private readonly mergeService: MergeService,
    private readonly storage: StorageService,
    private readonly workers: WorkerService,
    private readonly notifier: NotifyService,
    private readonly dataSource: DataSource,
    private readonly appLogs: AppLogService,
    private readonly issueFiling: ImproveIssueFilingService,
    private readonly publisher: ImprovePublishService,
    private readonly handoff: ImproveHandoffService,
    // A6 (optional so that what builds this service without them still works): the account's settings, and the questions a reading job reports.
    @Optional()
    @InjectRepository(ImproveSettings)
    private readonly settingsRepo?: Repository<ImproveSettings>,
    @Optional() private readonly questions?: QuestionsService,
    // A13: the plan's «да»/«нет» buttons in Telegram.
    @Optional() private readonly callbacks?: TelegramCallbackRegistry,
  ) {
    // Issues filed by bridge itself change the list: the next read goes to GitHub.
    if (this.issueFiling)
      this.issueFiling.onIssuesChanged = () => this.openIssues.clear();
  }

  private readonly openIssues = new SharedAsyncCache<IssueInfo[]>({
    ttlMs: OPEN_ISSUES_TTL_MS,
    maxEntries: 8,
    staleOnErrorMs: OPEN_ISSUES_STALE_MS,
    onStale: (key, since, error) =>
      this.logger.warn(
        `improve.issues_stale label=${key || '*'} since=${new Date(since).toISOString()}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ),
  });

  // ---------------------------------------------------------------- status

  status() {
    return {
      configured: this.github.isReady(),
      repo: this.github.repoName() ?? null,
      baseBranch: this.github.baseBranch(),
      label: PR_LABEL,
      models: IMPROVE_MODELS,
    };
  }

  // The open `loop` issues, each with its latest run (if any), for the page.
  // `all` lists every open issue, labelled or not.
  // The GitHub part is cached briefly (runs are looked up live); `fresh` bypasses the cache.
  // `onStale` is told when the list is the last good one (epoch ms) because GitHub failed.
  async listIssues(
    label = PR_LABEL,
    all = false,
    fresh = false,
    onStale?: (since: number) => void,
  ) {
    this.requireConfigured();

    const key = all ? '' : label;

    if (fresh) this.openIssues.clear();

    const { value: issues, staleSince } = await this.openIssues.getWithMeta(
      key,
      () => this.github.listOpenIssues(key, 100),
    );

    if (staleSince !== undefined) onStale?.(staleSince);
    const latest = new Map<number, Omit<ImproveRun, 'result' | 'baseline'>>();

    if (issues.length) {
      // Only the newest run per issue, without the heavy `result`/`baseline`.
      const columns = this.runs.metadata.columns
        .filter((c) => !['result', 'baseline'].includes(c.propertyName))
        .map((c) => `run.${c.propertyName}`);
      const runs = await this.runs
        .createQueryBuilder('run')
        .select(columns)
        .distinctOn(['run.issueNumber'])
        .where('run.kind = :kind', { kind: 'issue' })
        .andWhere('run.issueNumber IN (:...numbers)', {
          numbers: issues.map((issue) => issue.number),
        })
        .orderBy('run.issueNumber')
        .addOrderBy('run.id', 'DESC')
        .getMany();

      for (const run of runs) {
        if (run.issueNumber != null) latest.set(run.issueNumber, run);
      }
    }

    return issues.map((issue) => ({
      ...issue,
      run: latest.get(issue.number) ?? null,
    }));
  }

  // The list is polled, so it leaves out `result` (the whole analysis JSON) and
  // reports only whether there is one; getRun returns the full row.
  async listRuns(
    limit = 50,
  ): Promise<(Omit<ImproveRun, 'result'> & { hasResult: boolean })[]> {
    const columns = this.runs.metadata.columns
      .filter((c) => !['result', 'baseline'].includes(c.propertyName))
      .map((c) => `run.${c.propertyName}`);
    const { entities, raw } = await this.runs
      .createQueryBuilder('run')
      .select(columns)
      .addSelect('run.result IS NOT NULL', 'hasResult')
      .orderBy('run.id', 'DESC')
      .limit(Math.min(Math.max(limit, 1), 200))
      .getRawAndEntities<{ hasResult: boolean }>();

    return entities.map((run, i) => ({
      ...run,
      hasResult: Boolean(raw[i].hasResult),
    }));
  }

  async getRun(id: number): Promise<ImproveRun> {
    const run = await this.runs.findOne({ where: { id } });

    if (!run) throw new NotFoundException('Run not found');

    return run;
  }

  // ------------------------------------------------------------- start a run

  async startRun(
    userId: number,
    issueNumber: number,
    model: string,
    trigger: ImproveTrigger = 'manual',
    scheduleId: number | null = null,
    contextId: number | null = null,
    prechecked?: PrecheckedIssue,
    // A9: the run this one is the one more attempt after.
    escalatedFromRunId: number | null = null,
  ): Promise<ImproveRun> {
    return this.withReserved(
      `issue:${issueNumber}`,
      `Задача #${issueNumber} уже выполняется`,
      () =>
        this.startRunReserved(
          userId,
          issueNumber,
          model,
          trigger,
          scheduleId,
          contextId,
          prechecked,
          escalatedFromRunId,
        ),
    );
  }

  // `prechecked` comes from a batch start: it already looked for a blocking run, and may carry the issue from the cached list.
  private async startRunReserved(
    userId: number,
    issueNumber: number,
    model: string,
    trigger: ImproveTrigger,
    scheduleId: number | null,
    contextId: number | null,
    prechecked?: PrecheckedIssue,
    escalatedFromRunId: number | null = null,
  ): Promise<ImproveRun> {
    this.requireConfigured();
    this.requireIssueModel(model);

    if (!prechecked) {
      const blocking = await this.runs.findOne({
        where: {
          kind: 'issue',
          issueNumber,
          status: In([...ACTIVE_RUN_STATUSES, ImproveRunStatus.PrOpen]),
        },
      });

      if (blocking) throw new ConflictException(blockedMessage(blocking));
    }

    const issue =
      prechecked?.issue ?? (await this.github.getIssue(issueNumber));

    if (issue.isPull || issue.state !== 'open') {
      throw new BadRequestException(`#${issueNumber} — не открытая задача`);
    }

    // Recorded before the slow part so that a second start of the same issue sees it as active.
    const run = await this.runs.save(
      this.runs.create({
        userId,
        kind: 'issue',
        issueNumber: issue.number,
        issueTitle: issue.title.slice(0, 255),
        model,
        trigger,
        scheduleId,
        status: ImproveRunStatus.Preparing,
        jobId: null,
        contextId,
        escalatedFromRunId,
      }),
    );

    this.prepareRun(run, issue, contextId).catch((error) =>
      this.logger.warn(
        `Run ${run.id} could not be prepared: ${message(error)}`,
      ),
    );

    return run;
  }

  // The slow part of a start: the snapshot download and the parcel. Its outcome lands on the run
  // row (Queued with the job, or Failed with the reason); it never rejects.
  // A6: when the owner asked for it, a cheap model reads the task first (a job of its own); the real job is handed over when that is done.
  private async prepareRun(
    run: ImproveRun,
    issue: { number: number; title: string; body: string },
    contextId: number | null,
  ): Promise<void> {
    try {
      const prepared = await this.handoff.prepareSnapshot();

      if (await this.wantsClarification(run)) {
        if (await this.startClarification(run, issue, contextId, prepared)) {
          return;
        }
      }

      await this.launchOrPlan(run, issue, contextId, prepared, '');
    } catch (error) {
      await this.failPreparing(run, issue.number, error);
    }
  }

  private async failPreparing(
    run: ImproveRun,
    issueNumber: number,
    error: unknown,
  ): Promise<void> {
    await this.runs.update(
      {
        id: run.id,
        status: In([
          ImproveRunStatus.Preparing,
          ImproveRunStatus.Clarifying,
          ImproveRunStatus.AwaitingAnswer,
          ImproveRunStatus.Planning,
          ImproveRunStatus.AwaitingPlan,
        ]),
      },
      {
        status: ImproveRunStatus.Failed,
        error: message(error),
        finishedAt: new Date(),
      },
    );
    this.log(
      'warn',
      'improve.run_prepare_failed',
      `Run ${run.id}: issue #${issueNumber} could not be prepared: ${message(error)}`,
      { runId: run.id },
    );
  }

  // The job that does the work: the snapshot, the task (with the definition of done, and the owner's answers when there are any), a worker.
  private async launchRun(
    run: ImproveRun,
    issue: { number: number; title: string; body: string },
    contextId: number | null,
    prepared:
      Awaited<ReturnType<ImproveHandoffService['prepareSnapshot']>> | undefined,
    clarifications: string,
    // What the run says about how it started, when it is not «after the owner's answers» (A13: «по утверждённому плану»).
    note: string | null = null,
  ): Promise<void> {
    const snapshot = prepared ?? (await this.handoff.prepareSnapshot());
    const { job, baseSha, baseline, fileCount, model, routing } =
      await this.handoff.handToWorker(
        run.userId,
        run.model,
        {
          number: issue.number,
          title: issue.title,
          body: withDefinitionOfDone(`${issue.body}${clarifications}`),
        },
        `improve:${issue.number}`,
        `improve-${issue.number}.subscription.zip`,
        undefined,
        snapshot,
        contextId,
        true,
        run.trigger,
      );

    // Guarded by status: a run that was failed as lost in the meantime stays so.
    const res = await this.runs.update(
      {
        id: run.id,
        status: In([
          ImproveRunStatus.Preparing,
          ImproveRunStatus.Clarifying,
          ImproveRunStatus.AwaitingAnswer,
        ]),
      },
      {
        status: ImproveRunStatus.Queued,
        jobId: job.id,
        baseSha,
        baseline: JSON.stringify(baseline),
        note:
          note ??
          (clarifications
            ? 'Запуск после уточнения: ответы владельца в задаче'
            : null),
        // 'auto': the run now says which model it really runs on, and why
        ...(routing ? { model, routing } : {}),
      },
    );

    if (res.affected !== 1) {
      await this.workers.cancel(job.id, run.userId).catch(() => undefined);

      return;
    }

    run.status = ImproveRunStatus.Queued;
    run.jobId = job.id;
    run.baseSha = baseSha;
    if (routing) {
      run.model = model;
      run.routing = routing;
    }
    this.log(
      'info',
      'improve.run_started',
      `Run ${run.id}: issue #${issue.number} → job ${job.id} (${run.model}, ${run.trigger})`,
      { runId: run.id, jobId: job.id, files: fileCount },
    );
  }

  // ------------------------------------------------ A6: read the task before the run

  private async wantsClarification(run: ImproveRun): Promise<boolean> {
    if (!this.settingsRepo || !this.questions) return false;

    const settings = await this.settingsRepo.findOne({
      where: { userId: run.userId },
    });

    return shouldClarify(settings?.clarifyBeforeRun, run.model, run.trigger);
  }

  // Hands a cheap model the task to READ (not to do). Returns true when the reading started; false (advisory: nothing is lost) lets the run go on as it
  // would have without it.
  private async startClarification(
    run: ImproveRun,
    issue: { number: number; title: string; body: string },
    contextId: number | null,
    prepared: Awaited<ReturnType<ImproveHandoffService['prepareSnapshot']>>,
  ): Promise<boolean> {
    try {
      const { job } = await this.handoff.handToWorker(
        run.userId,
        CLARIFY_MODEL,
        {
          number: issue.number,
          title: issue.title,
          body: clarifyPrompt(issue),
        },
        `improve:${issue.number}`,
        `improve-clarify-${issue.number}.subscription.zip`,
        undefined,
        prepared,
        contextId,
        false,
        run.trigger,
      );
      const res = await this.runs.update(
        { id: run.id, status: ImproveRunStatus.Preparing },
        {
          status: ImproveRunStatus.Clarifying,
          jobId: job.id,
          note: 'Перед запуском задачу читает Haiku: не осталось ли неясного',
        },
      );

      if (res.affected !== 1) {
        await this.workers.cancel(job.id, run.userId).catch(() => undefined);

        return true;
      }

      run.status = ImproveRunStatus.Clarifying;
      run.jobId = job.id;
      this.log(
        'info',
        'improve.clarify_started',
        `Run ${run.id}: issue #${issue.number} is read first (job ${job.id})`,
        { runId: run.id, jobId: job.id },
      );

      return true;
    } catch (error) {
      this.logger.warn(
        `Run ${run.id}: the reading before the run could not be started, going on without it: ${message(error)}`,
      );

      return false;
    }
  }

  // The reading job is over: nothing blocking → the real run; questions → wait for the owner. A reading that failed is not a reason to stop: it is
  // advisory, the run goes on as it would have without it.
  private async advanceClarifying(
    run: ImproveRun,
    job: JobStatusRow | undefined,
  ): Promise<void> {
    if (!job) return;

    if (job.status === JobStatus.Cancelled) {
      await this.publisher.finish(run, ImproveRunStatus.Cancelled, {
        note: 'Чтение задачи остановлено',
      });

      return;
    }

    if (job.status !== JobStatus.Succeeded && job.status !== JobStatus.Failed) {
      if (run.status !== ImproveRunStatus.Clarifying) return;

      return;
    }

    // Claimed once even if two ticks overlap.
    const claim = await this.runs.update(
      { id: run.id, status: ImproveRunStatus.Clarifying },
      { status: ImproveRunStatus.Preparing },
    );

    if (claim.affected !== 1) return;

    run.status = ImproveRunStatus.Preparing;

    // What the reading changed (nothing, if it behaved) is not wanted: the result parcel is dropped.
    if (job.resultFileId) {
      await this.storage
        .findOwned(job.resultFileId, run.userId)
        .then((file) => this.storage.delete(file))
        .catch(() => undefined);
    }

    try {
      const found =
        job.status === JobStatus.Succeeded && this.questions
          ? await this.questions.forJob(run.userId, job.id)
          : [];
      const open = found.filter((question) => question.resolvedAt === null);

      if (open.length === 0) {
        await this.launchFromRun(run, '');

        return;
      }

      await this.runs.update(
        { id: run.id, status: ImproveRunStatus.Preparing },
        {
          status: ImproveRunStatus.AwaitingAnswer,
          note: `Ждёт ответов: ${open.length} — страница «Вопросы», карточка improve:${run.issueNumber}`,
        },
      );
      run.status = ImproveRunStatus.AwaitingAnswer;
      this.log(
        'info',
        'improve.awaiting_answer',
        `Run ${run.id}: issue #${run.issueNumber} waits for ${open.length} answer(s)`,
        { runId: run.id, jobId: job.id },
      );
      await this.notifier.send(
        `❓ Задача #${run.issueNumber} «${run.issueTitle.slice(0, 80)}»: перед запуском нужны ответы (${open.length}) — страница «Вопросы», карточка improve:${run.issueNumber}. Запуск стартует сам, когда ответите на все; сразу — «Запустить без ответов» на странице Improve.`,
      );
    } catch (error) {
      await this.failPreparing(run, run.issueNumber as number, error);
    }
  }

  // The real run of a run that was waiting or being read: the issue as it is now, plus the answers.
  private async launchFromRun(
    run: ImproveRun,
    clarifications: string,
    // false for the run that follows an approved plan (it must not be planned again).
    mayPlan = true,
    note: string | null = null,
  ): Promise<void> {
    const issue = await this.github.getIssue(run.issueNumber as number);

    if (issue.isPull || issue.state !== 'open') {
      await this.publisher.finish(run, ImproveRunStatus.Cancelled, {
        note: `#${run.issueNumber} уже не открытая задача — запуск отменён`,
      });

      return;
    }

    if (mayPlan) {
      await this.launchOrPlan(
        run,
        issue,
        run.contextId ?? null,
        undefined,
        clarifications,
      );

      return;
    }

    await this.launchRun(
      run,
      issue,
      run.contextId ?? null,
      undefined,
      clarifications,
      note,
    );
  }

  // Runs whose questions have all been answered start by themselves.
  private async resumeAnswered(): Promise<void> {
    if (!this.questions) return;

    const waiting = await this.runs.find({
      where: { status: ImproveRunStatus.AwaitingAnswer },
      order: { id: 'ASC' },
    });

    for (const run of waiting) {
      if (!run.jobId) continue;

      const asked = await this.questions.forJob(run.userId, run.jobId);

      if (!allAnswered(asked)) continue;

      await this.resume(run, asked).catch((error) =>
        this.logger.warn(
          `Run ${run.id} could not be resumed: ${message(error)}`,
        ),
      );
    }
  }

  private async resume(
    run: ImproveRun,
    asked: Array<{ text: string; answer: string | null }>,
  ): Promise<void> {
    const claim = await this.runs.update(
      { id: run.id, status: ImproveRunStatus.AwaitingAnswer },
      { status: ImproveRunStatus.Preparing },
    );

    if (claim.affected !== 1) return;

    run.status = ImproveRunStatus.Preparing;

    try {
      await this.launchFromRun(run, clarificationsSection(asked));
    } catch (error) {
      await this.failPreparing(run, run.issueNumber as number, error);
    }
  }

  // The owner does not want to wait for the answers (or does not know them): the run starts now, with the answers there are, and what was left
  // open says so in its task.
  async continueRun(id: number, userId: number): Promise<ImproveRun> {
    const run = await this.runs.findOne({ where: { id } });

    if (!run) throw new NotFoundException('Run not found');
    if (run.status !== ImproveRunStatus.AwaitingAnswer || !run.jobId) {
      throw new ConflictException('Запуск не ждёт ответов');
    }

    const asked = this.questions
      ? await this.questions.forJob(run.userId ?? userId, run.jobId)
      : [];

    await this.resume(run, asked);
    // What stayed open is settled, so the card does not stay as an open task.
    await this.questions?.resolveForJob(run.userId ?? userId, run.jobId);

    return (await this.runs.findOne({ where: { id } })) ?? run;
  }

  // ------------------------------------------------ A13: plan a large task, and wait for the owner's yes

  onModuleInit(): void {
    // `plan:ok:<run>` / `plan:no:<run>` — the buttons of the plan message in Telegram.
    this.callbacks?.register('plan', async (rest) => {
      const [answer, id] = rest.split(':');
      const runId = Number(id);

      if (!Number.isInteger(runId) || runId < 1) return 'Кнопка не распознана';

      const run =
        answer === 'ok'
          ? await this.approvePlan(runId)
          : answer === 'no'
            ? await this.rejectPlan(runId)
            : null;

      if (!run) return 'Кнопка не распознана';

      return answer === 'ok'
        ? `✅ План принят — задача #${run.issueNumber} пошла в работу`
        : `✖ План отклонён — запуск по задаче #${run.issueNumber} остановлен`;
    });
  }

  // The run, or a plan first: only for a run somebody started, on a task the router sizes at tier 3–4, with the switch on. A planner that cannot be
  // started is not a reason to stop: the run goes on as it would have without a plan.
  private async launchOrPlan(
    run: ImproveRun,
    issue: { number: number; title: string; body: string },
    contextId: number | null,
    prepared:
      Awaited<ReturnType<ImproveHandoffService['prepareSnapshot']>> | undefined,
    clarifications: string,
  ): Promise<void> {
    const tier = await this.wantsPlan(run, issue, clarifications);

    if (tier !== null) {
      if (
        await this.startPlanning(
          run,
          issue,
          contextId,
          prepared,
          clarifications,
          tier,
        )
      ) {
        return;
      }
    }

    await this.launchRun(run, issue, contextId, prepared, clarifications);
  }

  // The task's tier when it is to be planned, null when it is not.
  private async wantsPlan(
    run: ImproveRun,
    issue: { title: string; body: string },
    clarifications: string,
  ): Promise<number | null> {
    if (!this.settingsRepo || !PLAN_TRIGGERS.includes(run.trigger)) return null;

    const settings = await this.settingsRepo.findOne({
      where: { userId: run.userId },
    });

    // The sizing is only asked for when the switch is on (it can cost a call of its own).
    if (!settings?.planBeforeRun) return null;

    const tier = await this.handoff.tierOf(run.userId, {
      title: issue.title,
      body: `${issue.body}${clarifications}`,
    });

    return shouldPlan(true, tier, run.trigger) ? tier : null;
  }

  private async startPlanning(
    run: ImproveRun,
    issue: { number: number; title: string; body: string },
    contextId: number | null,
    prepared:
      Awaited<ReturnType<ImproveHandoffService['prepareSnapshot']>> | undefined,
    clarifications: string,
    tier: number,
  ): Promise<boolean> {
    try {
      const { job } = await this.handoff.handToWorker(
        run.userId,
        PLAN_MODEL,
        {
          number: issue.number,
          title: issue.title,
          body: planPrompt({
            number: issue.number,
            title: issue.title,
            body: `${issue.body}${clarifications}`,
          }),
        },
        `improve:${issue.number}`,
        `improve-plan-${issue.number}.subscription.zip`,
        undefined,
        prepared ?? (await this.handoff.prepareSnapshot()),
        contextId,
        false,
        run.trigger,
      );
      const res = await this.runs.update(
        {
          id: run.id,
          status: In([
            ImproveRunStatus.Preparing,
            ImproveRunStatus.Clarifying,
            ImproveRunStatus.AwaitingAnswer,
          ]),
        },
        {
          status: ImproveRunStatus.Planning,
          jobId: job.id,
          plan: { clarifications, tier },
          note: 'Крупная задача: перед работой составляется план — он ждёт вашего «да»',
        },
      );

      if (res.affected !== 1) {
        await this.workers.cancel(job.id, run.userId).catch(() => undefined);

        return true;
      }

      run.status = ImproveRunStatus.Planning;
      run.jobId = job.id;
      run.plan = { clarifications, tier };
      this.log(
        'info',
        'improve.plan_started',
        `Run ${run.id}: issue #${issue.number} is planned first (job ${job.id})`,
        { runId: run.id, jobId: job.id },
      );

      return true;
    } catch (error) {
      this.logger.warn(
        `Run ${run.id}: the plan could not be started, going on without it: ${message(error)}`,
      );

      return false;
    }
  }

  // The planning job is over: a plan → wait for the owner's answer; no plan (the job failed, or wrote nothing usable) → the work goes on without it,
  // and says so — a planner that failed is not a reason to stop a task.
  private async advancePlanning(
    run: ImproveRun,
    job: JobStatusRow | undefined,
  ): Promise<void> {
    if (!job) return;

    if (job.status === JobStatus.Cancelled) {
      await this.publisher.finish(run, ImproveRunStatus.Cancelled, {
        note: 'Составление плана остановлено',
      });

      return;
    }

    if (job.status !== JobStatus.Succeeded && job.status !== JobStatus.Failed)
      return;

    // Claimed once even if two ticks overlap.
    const claim = await this.runs.update(
      { id: run.id, status: ImproveRunStatus.Planning },
      { status: ImproveRunStatus.Preparing },
    );

    if (claim.affected !== 1) return;

    run.status = ImproveRunStatus.Preparing;

    const clarifications = run.plan?.clarifications ?? '';
    let plan: ReturnType<typeof parsePlan> | null = null;
    let problem = 'планировщик не отработал';

    try {
      if (job.status === JobStatus.Succeeded && job.resultFileId) {
        const file = await this.storage.findOwned(job.resultFileId, run.userId);
        const raw = (
          await readResultParcel(await this.storage.readBytes(file))
        ).get(PLAN_FILE);

        // What the planning wrote besides its file is not wanted.
        await this.storage.delete(file).catch(() => undefined);

        if (raw) {
          plan = parsePlan(utf8Text(raw), clarifications);
          plan.tier = run.plan?.tier ?? null;
        } else problem = `планировщик не создал ${PLAN_FILE}`;
      }
    } catch (error) {
      problem = message(error);
    }

    try {
      if (!plan) {
        await this.runs.update(run.id, { plan: null });
        await this.launchFromRun(
          run,
          clarifications,
          false,
          `План не получился (${problem}) — работа идёт без него`,
        );

        return;
      }

      await this.runs.update(
        { id: run.id, status: ImproveRunStatus.Preparing },
        {
          status: ImproveRunStatus.AwaitingPlan,
          plan,
          note: 'План ждёт вашего решения: Telegram или страница Improve',
        },
      );
      run.status = ImproveRunStatus.AwaitingPlan;
      run.plan = plan;
      this.log(
        'info',
        'improve.awaiting_plan',
        `Run ${run.id}: issue #${run.issueNumber} has a plan of ${plan.steps.length} step(s) and waits for the owner`,
        { runId: run.id, jobId: job.id },
      );
      await this.notifier.sendWithButtons(
        formatPlan(
          plan,
          { issueNumber: run.issueNumber, issueTitle: run.issueTitle },
          { tier: plan.tier ?? null },
        ),
        [
          [
            {
              text: '✅ Выполнять по плану',
              callback_data: `plan:ok:${run.id}`,
            },
            { text: '✖ Отклонить', callback_data: `plan:no:${run.id}` },
          ],
        ],
      );
    } catch (error) {
      await this.failPreparing(run, run.issueNumber as number, error);
    }
  }

  // The owner said yes: the work starts, with the approved steps in its task.
  async approvePlan(id: number): Promise<ImproveRun> {
    const run = await this.runs.findOne({ where: { id } });

    if (!run) throw new NotFoundException('Run not found');
    if (run.status !== ImproveRunStatus.AwaitingPlan || !run.plan?.steps) {
      throw new ConflictException('План уже решён или запуск остановлен');
    }

    const claim = await this.runs.update(
      { id, status: ImproveRunStatus.AwaitingPlan },
      { status: ImproveRunStatus.Preparing },
    );

    if (claim.affected !== 1) {
      throw new ConflictException('План уже решён или запуск остановлен');
    }

    run.status = ImproveRunStatus.Preparing;

    try {
      await this.launchFromRun(
        run,
        planSection(run.plan as ReturnType<typeof parsePlan>),
        false,
        'Запуск по утверждённому плану: шаги — в задаче, проверка после каждого',
      );
    } catch (error) {
      await this.failPreparing(run, run.issueNumber as number, error);
    }

    return (await this.runs.findOne({ where: { id } })) ?? run;
  }

  // The owner said no: nothing is done.
  async rejectPlan(id: number): Promise<ImproveRun> {
    const run = await this.runs.findOne({ where: { id } });

    if (!run) throw new NotFoundException('Run not found');
    if (run.status !== ImproveRunStatus.AwaitingPlan) {
      throw new ConflictException('План уже решён или запуск остановлен');
    }

    await this.publisher.finish(run, ImproveRunStatus.Cancelled, {
      note: 'План отклонён владельцем — работа не начиналась',
    });

    return (await this.runs.findOne({ where: { id } })) ?? run;
  }

  // CI went red on an open Improve PR: a worker gets the PR's branch as it is now, with the failing
  // checks in front of it. Its result becomes a new commit on that same branch (publishRepair) — no
  // new PR, and CI runs again on the push.
  async startRepair(
    parent: ImproveRun,
    pull: { number: number; headSha: string; branch: string },
    failures: string,
    // A9: the attempt on a stronger model after the automatic ones did not turn CI green.
    escalation?: { model: string; fromRunId: number; note: string },
  ): Promise<ImproveRun> {
    return this.withReserved(
      `pr:${pull.number}`,
      `PR #${pull.number} уже исправляется`,
      () => this.startRepairReserved(parent, pull, failures, escalation),
    );
  }

  private async startRepairReserved(
    parent: ImproveRun,
    pull: { number: number; headSha: string; branch: string },
    failures: string,
    escalation?: { model: string; fromRunId: number; note: string },
  ): Promise<ImproveRun> {
    this.requireConfigured();

    const model = escalation?.model ?? parent.model;
    const attempt =
      (await this.runs.count({
        where: { kind: 'repair', prNumber: pull.number, trigger: 'ci' },
      })) + 1;
    const { job, baseSha, baseline, fileCount } =
      await this.handoff.handToWorker(
        parent.userId,
        model,
        {
          number: parent.issueNumber as number,
          title: `Fix CI on PR #${pull.number}: ${parent.issueTitle}`,
          body: withDefinitionOfDone(
            repairBody({
              prNumber: pull.number,
              branch: pull.branch,
              issueNumber: parent.issueNumber,
              issueTitle: parent.issueTitle,
              attempt,
              failures,
            }),
          ),
        },
        `improve:${parent.issueNumber}:repair:${attempt}`,
        `improve-${parent.issueNumber}-repair-${attempt}.subscription.zip`,
        { sha: pull.headSha, branch: pull.branch },
        undefined,
        null,
        true,
        'ci',
      );
    const run = await this.runs.save(
      this.runs.create({
        userId: parent.userId,
        kind: 'repair',
        issueNumber: parent.issueNumber,
        issueTitle: parent.issueTitle,
        model,
        trigger: 'ci',
        escalatedFromRunId: escalation?.fromRunId ?? null,
        status: ImproveRunStatus.Queued,
        jobId: job.id,
        baseSha,
        baseline: JSON.stringify(baseline),
        branch: pull.branch,
        prNumber: pull.number,
        prUrl: parent.prUrl,
        note:
          escalation?.note ??
          `Автоисправление CI, попытка ${attempt} из ${MAX_REPAIRS_PER_PR}`,
      }),
    );

    this.log(
      'info',
      'improve.repair_started',
      `Run ${run.id}: CI repair ${attempt}/${MAX_REPAIRS_PER_PR} for PR #${pull.number} → job ${job.id} (${model})`,
      { runId: run.id, jobId: job.id, prNumber: pull.number, files: fileCount },
    );

    return run;
  }

  // "Fix this PR", asked for from the chat and confirmed by the person there: a worker gets the PR's
  // branch as it is now and the request in front of it; its result becomes a new commit on that same
  // branch (publishRepair path), never a new PR and never a force-push. Protected paths are dropped
  // at publish like for every other run.
  async startPrFix(
    userId: number,
    prNumber: number,
    instruction: string,
    model: string,
  ): Promise<ImproveRun> {
    return this.withReserved(
      `pr:${prNumber}`,
      `PR #${prNumber} уже исправляется`,
      () => this.startPrFixReserved(userId, prNumber, instruction, model),
    );
  }

  // One start per key at a time (`issue:N`, `pr:N` — chat change or CI repair — or `analysis`):
  // the active-run checks only see a run once it is saved, after the slow handoff.
  private async withReserved<T>(
    key: string,
    busyMessage: string,
    start: () => Promise<T>,
  ): Promise<T> {
    if (this.starting.has(key)) {
      throw new ConflictException(busyMessage);
    }

    this.starting.add(key);

    try {
      return await start();
    } finally {
      this.starting.delete(key);
    }
  }

  private async startPrFixReserved(
    userId: number,
    prNumber: number,
    instruction: string,
    model: string,
  ): Promise<ImproveRun> {
    this.requireConfigured();
    this.requireModel(model);

    const active = await this.runs.count({
      where: {
        kind: 'repair',
        prNumber,
        status: In(ACTIVE_RUN_STATUSES),
      },
    });

    if (active > 0) {
      throw new ConflictException(`PR #${prNumber} уже исправляется`);
    }

    const pull = await this.github.getPull(prNumber);

    if (pull.state !== 'open' || pull.merged) {
      throw new BadRequestException(`PR #${prNumber} не открыт`);
    }

    if (!pull.headRepo || pull.headRepo !== this.github.repoName()) {
      throw new BadRequestException(
        `PR #${prNumber} из другого репозитория — в его ветку нельзя отправить изменения`,
      );
    }

    const attempt =
      (await this.runs.count({
        where: { kind: 'repair', prNumber, trigger: 'chat' },
      })) + 1;
    // Recorded before the slow part so that a second fix of the same PR sees it as active.
    const run = await this.runs.save(
      this.runs.create({
        userId,
        kind: 'repair',
        issueNumber: null,
        issueTitle: pull.title.slice(0, 255),
        model,
        trigger: 'chat',
        status: ImproveRunStatus.Preparing,
        jobId: null,
        branch: pull.headRef,
        prNumber,
        prUrl: pull.htmlUrl,
        note: `Правка PR из чата: ${instruction.replace(/\s+/g, ' ').trim().slice(0, 150)}`,
      }),
    );

    this.preparePrFix(run, pull, instruction, attempt).catch((error) =>
      this.logger.warn(
        `Run ${run.id} could not be prepared: ${message(error)}`,
      ),
    );

    return run;
  }

  // The slow part of a PR fix: the PR head's snapshot and the parcel. Its outcome lands on the run
  // row (Queued with the job, or Failed with the reason); it never rejects.
  private async preparePrFix(
    run: ImproveRun,
    pull: { title: string; headRef: string; headSha: string },
    instruction: string,
    attempt: number,
  ): Promise<void> {
    const prNumber = run.prNumber as number;

    try {
      const { job, baseSha, baseline, fileCount } =
        await this.handoff.handToWorker(
          run.userId,
          run.model,
          {
            number: `pr-${prNumber}`,
            title: `Change PR #${prNumber}: ${pull.title}`,
            body: withDefinitionOfDone(
              prFixBody({
                prNumber,
                prTitle: pull.title,
                branch: pull.headRef,
                instruction,
              }),
            ),
          },
          `improve:pr-${prNumber}:chat:${attempt}`,
          `improve-pr-${prNumber}-chat-${attempt}.subscription.zip`,
          { sha: pull.headSha, branch: pull.headRef },
          undefined,
          null,
          true,
          'chat',
        );

      // Guarded by status: a run that was failed as lost in the meantime stays so.
      const res = await this.runs.update(
        { id: run.id, status: ImproveRunStatus.Preparing },
        {
          status: ImproveRunStatus.Queued,
          jobId: job.id,
          baseSha,
          baseline: JSON.stringify(baseline),
        },
      );

      if (res.affected !== 1) {
        await this.workers.cancel(job.id, run.userId).catch(() => undefined);

        return;
      }

      run.status = ImproveRunStatus.Queued;
      run.jobId = job.id;
      run.baseSha = baseSha;
      this.log(
        'info',
        'improve.pr_fix_started',
        `Run ${run.id}: chat change of PR #${prNumber} → job ${job.id} (${run.model})`,
        { runId: run.id, jobId: job.id, prNumber, files: fileCount },
      );
    } catch (error) {
      await this.runs.update(
        { id: run.id, status: ImproveRunStatus.Preparing },
        {
          status: ImproveRunStatus.Failed,
          error: message(error),
          finishedAt: new Date(),
        },
      );
      this.log(
        'warn',
        'improve.pr_fix_prepare_failed',
        `Run ${run.id}: chat change of PR #${prNumber} could not be prepared: ${message(error)}`,
        { runId: run.id },
      );
    }
  }

  // The chat's "merge this PR" card, after the person confirmed it — a direct,
  // synchronous GitHub call (no worker job, no ImproveRun row to track).
  // Closes an Improve pull request that conflicts with the base and does its issue again on the current base — at most once per issue.
  // The old run is freed first (a run is refused while another has an open PR for the issue); if the new run cannot start, it is put
  // back and the PR is left alone. The PR is closed only after the new run exists.
  async redoOnConflict(parent: ImproveRun): Promise<ImproveRun> {
    const prNumber = parent.prNumber as number;
    const issueNumber = parent.issueNumber as number;
    const earlier = await this.runs.count({
      where: { kind: 'issue', issueNumber, trigger: 'conflict' },
    });

    if (earlier > 0) {
      throw new ConflictException(
        `Задача #${issueNumber} уже переделывалась после конфликта`,
      );
    }

    const previous = { status: parent.status, note: parent.note };

    parent.status = ImproveRunStatus.Cancelled;
    parent.note = `PR #${prNumber} закрыт: конфликт с основной веткой, задача переделывается`;
    await this.runs.save(parent);

    let run: ImproveRun;

    try {
      run = await this.startRun(
        parent.userId,
        issueNumber,
        parent.model,
        'conflict',
        parent.scheduleId,
      );
    } catch (error) {
      parent.status = previous.status;
      parent.note = previous.note;
      await this.runs.save(parent);

      throw error;
    }

    try {
      await this.github.closePull(
        prNumber,
        `Closed by bridge: this branch conflicts with the base, so the issue is done again on the current base (run ${run.id}).`,
      );

      if (parent.branch) await this.github.deleteBranch(parent.branch);
    } catch (error) {
      this.logger.warn(
        `PR #${prNumber} was replaced by run ${run.id} but could not be closed: ${message(error)}`,
      );
    }

    this.log(
      'info',
      'improve.conflict_redo',
      `PR #${prNumber} conflicts with the base: issue #${issueNumber} redone as run ${run.id}`,
      { runId: run.id, prNumber, issueNumber },
    );

    return run;
  }

  async startPrMerge(prNumber: number) {
    const result = await this.mergeService.mergeAny(prNumber);

    this.log(
      'info',
      'improve.pr_merge',
      `PR #${prNumber}: ${result.merged ? 'merged' : `refused (${result.reason})`}`,
      { prNumber, merged: result.merged },
    );

    return result;
  }

  async cancelRun(id: number, userId: number): Promise<ImproveRun> {
    const run = await this.runs.findOne({ where: { id } });

    if (!run) throw new NotFoundException('Run not found');
    if (!ACTIVE_RUN_STATUSES.includes(run.status)) return run;

    if (run.status === ImproveRunStatus.Publishing) {
      throw new ConflictException(
        'The run is already being published and cannot be cancelled',
      );
    }

    // Guarded by status: a run claimed for publishing in between is left alone.
    const res = await this.runs.update(
      {
        id,
        status: In([
          ImproveRunStatus.Queued,
          ImproveRunStatus.Running,
          ImproveRunStatus.Clarifying,
          ImproveRunStatus.AwaitingAnswer,
          ImproveRunStatus.Planning,
          ImproveRunStatus.AwaitingPlan,
        ]),
      },
      { status: ImproveRunStatus.Cancelled, finishedAt: new Date() },
    );

    if (res.affected === 1 && run.jobId) {
      await this.workers.cancel(run.jobId, run.userId ?? userId);
    }

    return (await this.runs.findOne({ where: { id } })) ?? run;
  }

  // A publish that failed after the worker had already succeeded (a token without
  // rights, a GitHub outage) is repeated from the kept result parcel — no new job.
  async retryPublish(id: number, userId: number): Promise<ImproveRun> {
    const run = await this.runs.findOne({ where: { id } });

    if (!run) throw new NotFoundException('Run not found');
    if (run.kind === 'analysis' || run.status !== ImproveRunStatus.Failed) {
      throw new ConflictException(
        'Повторить публикацию можно только для запуска в статусе «ошибка»',
      );
    }
    if (!run.jobId) {
      throw new ConflictException('У запуска нет задачи worker');
    }

    const job = await this.workers.findOwned(run.jobId, run.userId ?? userId);

    if (job.status !== JobStatus.Succeeded || !job.resultFileId) {
      throw new ConflictException('Задача worker не дала результата');
    }

    try {
      const file = await this.storage.findOwned(
        job.resultFileId,
        run.userId ?? userId,
      );

      if (!(await this.storage.exists(file))) throw new Error('file is gone');
    } catch {
      throw new ConflictException(
        'Файл результата уже удалён — запустите задачу заново',
      );
    }

    // Claimed exactly once even if the button is pressed twice.
    const claim = await this.runs.update(
      { id: run.id, status: ImproveRunStatus.Failed },
      { status: ImproveRunStatus.Publishing, error: null, finishedAt: null },
    );

    if (claim.affected !== 1) {
      throw new ConflictException('Публикация уже повторяется');
    }

    run.status = ImproveRunStatus.Publishing;
    run.error = null;
    run.finishedAt = null;
    // The owner pressed «publish again»: a result whose check failed is published as it is, on their say.
    await this.publisher.publish(run, job.resultFileId, { skipGate: true });

    return run;
  }

  // ------------------------------------------------- follow the jobs, publish

  @Interval(ADVANCE_EVERY_MS)
  @LeaderOnly()
  async advance(): Promise<void> {
    if (this.advancing) return;

    this.advancing = true;

    try {
      await this.abandonStalePublishing().catch((error) =>
        this.logger.warn(
          `Stale publishing runs could not be checked: ${message(error)}`,
        ),
      );

      await this.followRetriedJobs().catch((error) =>
        this.logger.warn(
          `Retried jobs could not be followed: ${message(error)}`,
        ),
      );

      const active = await this.runs.find({
        where: {
          status: In([
            ImproveRunStatus.Queued,
            ImproveRunStatus.Running,
            ImproveRunStatus.Clarifying,
            ImproveRunStatus.Planning,
          ]),
        },
        order: { id: 'ASC' },
      });

      const jobIds = active.flatMap((run) => (run.jobId ? [run.jobId] : []));
      const statuses = new Map(
        (await this.workers.findStatuses(jobIds)).map((job) => [job.id, job]),
      );

      for (const run of active) {
        await this.advanceOne(
          run,
          run.jobId ? statuses.get(run.jobId) : undefined,
        ).catch((error) =>
          this.logger.warn(
            `Run ${run.id} could not be advanced: ${message(error)}`,
          ),
        );
      }

      await this.resumeAnswered().catch((error) =>
        this.logger.warn(
          `Waiting runs could not be resumed: ${message(error)}`,
        ),
      );
    } finally {
      this.advancing = false;
    }
  }

  // A run whose job failed (a worker restart, a crash) is over — but the Worker page's "retry" starts a
  // NEW job over the same parcel, and when that one succeeds nothing pointed at it: the job read "done",
  // the run still read "error". So a recently failed run whose job failed or was stopped follows the
  // retry: it is queued again on the newer job, and advances from there as usual.
  private async followRetriedJobs(): Promise<void> {
    const failed = await this.runs.find({
      where: {
        status: ImproveRunStatus.Failed,
        jobId: Not(IsNull()),
        finishedAt: MoreThan(new Date(Date.now() - RETRY_FOLLOW_MS)),
      },
      order: { id: 'ASC' },
    });

    if (failed.length === 0) return;

    const oldIds = failed.map((run) => run.jobId as number);
    const olds = new Map(
      (await this.workers.findStatuses(oldIds)).map((job) => [job.id, job]),
    );
    // Only a failure that came from the job itself: a succeeded job whose publishing failed has "retry publish".
    const stopped = oldIds.filter((id) => {
      const status = olds.get(id)?.status;

      return status === JobStatus.Failed || status === JobStatus.Cancelled;
    });
    const retries = await this.workers.findRetriesOf(stopped);

    for (const run of failed) {
      const retry = retries.get(run.jobId as number);

      if (!retry || retry.userId !== run.userId) continue;

      const moved = await this.runs.update(
        { id: run.id, status: ImproveRunStatus.Failed },
        {
          jobId: retry.id,
          status: ImproveRunStatus.Queued,
          error: null,
          finishedAt: null,
        },
      );

      if (moved.affected === 1) {
        this.log(
          'info',
          'improve.job_retried',
          `Run ${run.id} (issue #${run.issueNumber}): follows the retried job ${retry.id} (was ${run.jobId})`,
          { runId: run.id, jobId: retry.id },
        );
      }
    }
  }

  // Publishing runs in-process, so a restart mid-publish leaves the run claimed for
  // good. The claim bumps `updatedAt`; one untouched for longer than the bound is
  // dead. Not retried on its own: a half-made branch or PR may already exist.
  private async abandonStalePublishing(): Promise<void> {
    await this.runs.update(
      {
        status: ImproveRunStatus.Preparing,
        updatedAt: LessThan(new Date(Date.now() - PREPARING_STALE_MS)),
      },
      {
        status: ImproveRunStatus.Failed,
        error: PREPARE_ABANDONED_ERROR,
        finishedAt: new Date(),
      },
    );

    const stale = await this.runs.find({
      where: {
        status: ImproveRunStatus.Publishing,
        updatedAt: LessThan(new Date(Date.now() - PUBLISHING_STALE_MS)),
      },
      order: { id: 'ASC' },
    });

    for (const run of stale) {
      await this.publisher.finish(run, ImproveRunStatus.Failed, {
        error: PUBLISH_ABANDONED_ERROR,
      });
      this.log(
        'warn',
        'improve.publish_abandoned',
        `Run ${run.id} (issue #${run.issueNumber}): publishing abandoned after a restart`,
        { runId: run.id, jobId: run.jobId ?? undefined },
      );
    }
  }

  async advanceOne(
    run: ImproveRun,
    job: JobStatusRow | undefined,
  ): Promise<void> {
    if (!run.jobId) return;

    if (!job || job.userId !== run.userId)
      throw new NotFoundException('Job not found');

    if (run.status === ImproveRunStatus.Clarifying) {
      return this.advanceClarifying(run, job);
    }

    if (run.status === ImproveRunStatus.Planning) {
      return this.advancePlanning(run, job);
    }

    if (job.status === JobStatus.Succeeded) {
      // Claimed exactly once even if two ticks overlap.
      const claim = await this.runs.update(
        {
          id: run.id,
          status: In([ImproveRunStatus.Queued, ImproveRunStatus.Running]),
        },
        { status: ImproveRunStatus.Publishing },
      );

      if (claim.affected === 1) {
        run.status = ImproveRunStatus.Publishing;

        if (run.kind === 'analysis')
          await this.finishAnalysis(run, job.resultFileId);
        else await this.publisher.publish(run, job.resultFileId);
      }

      return;
    }

    if (job.status === JobStatus.Failed) {
      // A worker restart already re-queued the job: go straight onto the retry instead of a false failure.
      const retry = (await this.workers.findRetriesOf([job.id])).get(job.id);

      if (retry && retry.userId === run.userId) {
        const moved = await this.runs.update(
          { id: run.id, status: run.status },
          {
            jobId: retry.id,
            status: ImproveRunStatus.Queued,
            error: null,
            finishedAt: null,
          },
        );

        if (moved.affected === 1) {
          this.log(
            'info',
            'improve.job_retried',
            `Run ${run.id} (issue #${run.issueNumber}): follows the retried job ${retry.id} (was ${run.jobId})`,
            { runId: run.id, jobId: retry.id },
          );
        }

        return;
      }

      await this.publisher.finish(run, ImproveRunStatus.Failed, {
        error: job.errorMessage ?? 'Задача worker завершилась ошибкой',
        // A worker that went away or a provider that had a bad moment says nothing about the model; anything else is the task not done (A9).
        failureCause: isTaskFailure(job) ? 'task' : null,
      });
    } else if (job.status === JobStatus.Cancelled) {
      await this.publisher.finish(run, ImproveRunStatus.Cancelled, {
        note: 'Задача worker остановлена',
      });
    } else {
      const next =
        job.status === JobStatus.Running
          ? ImproveRunStatus.Running
          : ImproveRunStatus.Queued;

      if (run.status !== next) await this.runs.update(run.id, { status: next });
    }
  }

  // -------------------------------------------------------------- analysis

  // A worker reads the repository and proposes one improvement per direction. The
  // proposals are filed as GitHub issues (labelled `loop`) right away when
  // `autoCreate`, otherwise kept on the run for review.
  async startAnalysis(
    userId: number,
    model: string,
    categories: AnalysisCategory[] = DEFAULT_CATEGORIES,
    autoCreate = false,
    trigger: ImproveTrigger = 'manual',
    scheduleId: number | null = null,
    autoStart = false,
    contextId: number | null = null,
  ): Promise<ImproveRun> {
    return this.withReserved('analysis', 'Анализ уже выполняется', () =>
      this.startAnalysisReserved(
        userId,
        model,
        categories,
        autoCreate,
        trigger,
        scheduleId,
        autoStart,
        contextId,
      ),
    );
  }

  private async startAnalysisReserved(
    userId: number,
    model: string,
    categories: AnalysisCategory[],
    autoCreate: boolean,
    trigger: ImproveTrigger,
    scheduleId: number | null,
    autoStart: boolean,
    contextId: number | null,
  ): Promise<ImproveRun> {
    this.requireConfigured();
    this.requireModel(model);

    if (categories.length === 0 || !categories.every(isCategory)) {
      throw new BadRequestException(
        'Выберите хотя бы одно направление анализа',
      );
    }

    const active = await this.runs.findOne({
      where: { kind: 'analysis', status: In(ACTIVE_RUN_STATUSES) },
    });

    if (active) {
      throw new ConflictException('Анализ уже выполняется');
    }

    // Recorded before the slow part so that a second start sees it as active.
    const run = await this.runs.save(
      this.runs.create({
        userId,
        kind: 'analysis',
        issueNumber: null,
        issueTitle: `Анализ: ${categories.map(categoryLabel).join(', ')}`.slice(
          0,
          255,
        ),
        model,
        trigger,
        scheduleId,
        status: ImproveRunStatus.Preparing,
        jobId: null,
        result: JSON.stringify({
          categories,
          autoCreate,
          autoStart,
          items: [],
        }),
      }),
    );

    this.prepareAnalysis(run, categories, contextId).catch((error) =>
      this.logger.warn(
        `Analysis ${run.id} could not be prepared: ${message(error)}`,
      ),
    );

    return run;
  }

  // The slow part of an analysis start: titles, log digest, snapshot and parcel. Its outcome lands
  // on the run row (Queued with the job, or Failed with the reason); it never rejects.
  private async prepareAnalysis(
    run: ImproveRun,
    categories: AnalysisCategory[],
    contextId: number | null,
  ): Promise<void> {
    try {
      const started = Date.now();
      const timed = async <T>(work: Promise<T>) => {
        const value = await work;

        return { value, ms: Date.now() - started };
      };
      const [titlesStep, digestStep, proposalStep, prepStep] =
        await Promise.all([
          timed(this.github.listIssueTitles()),
          timed(this.logDigest()),
          timed(this.proposalDigest(run.userId, categories)),
          timed(this.handoff.prepareSnapshot()),
        ]);
      const titles = titlesStep.value.map((issue) => issue.title);
      const date = new Date().toISOString().slice(0, 10);
      const { job, baseSha, fileCount } = await this.handoff.handToWorker(
        run.userId,
        run.model,
        {
          number: `analysis-${date}`,
          title: `Analysis ${date}`,
          body: buildAnalysisPrompt(
            titles,
            categories,
            digestStep.value,
            proposalStep.value,
          ),
        },
        'improve:analysis',
        `improve-analysis-${date}.subscription.zip`,
        undefined,
        prepStep.value,
        contextId,
        true,
        run.trigger,
      );

      // Guarded by status: a run cancelled or swept while preparing stays so.
      const res = await this.runs.update(
        { id: run.id, status: ImproveRunStatus.Preparing },
        { status: ImproveRunStatus.Queued, jobId: job.id, baseSha },
      );

      if (res.affected !== 1) {
        await this.workers.cancel(job.id, run.userId).catch(() => undefined);

        return;
      }

      run.status = ImproveRunStatus.Queued;
      run.jobId = job.id;
      run.baseSha = baseSha;
      this.log(
        'info',
        'improve.analysis_started',
        `Run ${run.id}: analysis (${categories.join(', ')}) → job ${job.id} (${run.model}, ${run.trigger})`,
        {
          runId: run.id,
          jobId: job.id,
          files: fileCount,
          phaseMs: {
            titles: titlesStep.ms,
            logDigest: digestStep.ms,
            proposalDigest: proposalStep.ms,
            snapshot: prepStep.ms,
            total: Date.now() - started,
          },
        },
      );
    } catch (error) {
      await this.runs
        .update(
          { id: run.id, status: ImproveRunStatus.Preparing },
          {
            status: ImproveRunStatus.Failed,
            error: message(error),
            finishedAt: new Date(),
          },
        )
        .catch(() => undefined);
      this.log(
        'warn',
        'improve.analysis_prepare_failed',
        `Run ${run.id}: analysis could not be prepared: ${message(error)}`,
        { runId: run.id },
      );
    }
  }

  // What the system's own logs say lately (Profile → Logs). Best-effort: an
  // analysis must still run when the log table is unavailable or empty.
  private async logDigest(): Promise<string> {
    try {
      const [summary, recent] = await Promise.all([
        this.appLogs.summary(LOG_DIGEST_DAYS),
        this.appLogs.list({
          days: LOG_DIGEST_DAYS,
          levels: ['warn', 'error'],
          limit: LOG_DIGEST_ROWS,
        }),
      ]);

      return buildLogDigest(summary, recent, LOG_DIGEST_ROWS);
    } catch (error) {
      this.logger.warn(`Log digest skipped: ${message(error)}`);

      return '';
    }
  }

  // A5: issue number → why the owner closed its pull request without a merge. Best-effort: the digest is the better for it, never the worse.
  private async closedReasons(userId: number): Promise<Map<number, string>> {
    const reasons = new Map<number, string>();

    try {
      const closed = await this.runs.manager.find(ImproveOutcome, {
        where: { userId, state: 'closed', closeReason: Not(IsNull()) },
        select: { runId: true, closeReason: true },
      });

      if (closed.length === 0) return reasons;

      const sources = await this.runs.find({
        where: { id: In(closed.map((row) => row.runId)) },
        select: { id: true, issueNumber: true },
      });
      const byRun = new Map(
        closed.map((row) => [row.runId, row.closeReason as string]),
      );

      for (const source of sources) {
        const reason = byRun.get(source.id);

        if (source.issueNumber && reason)
          reasons.set(source.issueNumber, reason);
      }
    } catch (error) {
      this.logger.warn(`Closed-PR reasons skipped: ${message(error)}`);
    }

    return reasons;
  }

  // Proposals from this account's past analysis runs in the directions being run now (filed, in progress, a
  // duplicate, or shown and left unfiled) — see buildProposalDigest for why this is worth sending at all.
  // Best-effort: an analysis must still run when a row's result does not parse.
  private async proposalDigest(
    userId: number,
    categories: AnalysisCategory[],
  ): Promise<string> {
    try {
      const rows = await this.runs.find({
        where: { userId, kind: 'analysis', status: ImproveRunStatus.Analyzed },
        select: { result: true },
        order: { createdAt: 'DESC' },
        take: PROPOSAL_DIGEST_RUNS,
      });

      const items = rows.flatMap((row) => {
        try {
          const parsed = JSON.parse(row.result ?? '{}') as AnalysisResult;

          return Array.isArray(parsed.items) ? parsed.items : [];
        } catch {
          return [];
        }
      }) as PastProposalItem[];

      return buildProposalDigest(
        items,
        categories,
        await this.closedReasons(userId),
      );
    } catch (error) {
      this.logger.warn(`Proposal digest skipped: ${message(error)}`);

      return '';
    }
  }

  // The worker's backlog → one proposal per direction → (optionally) GitHub issues.
  async finishAnalysis(
    run: ImproveRun,
    resultFileId: number | null,
  ): Promise<void> {
    try {
      if (!resultFileId) throw new Error('У задачи worker нет результата');

      const file = await this.storage.findOwned(resultFileId, run.userId);
      const result = await readResultParcel(await this.storage.readBytes(file));
      const raw = result.get(BACKLOG_FILE);

      if (!raw) throw new Error(`Worker не создал ${BACKLOG_FILE}`);

      const stored = JSON.parse(run.result ?? '{}') as AnalysisResult;
      const items = pickOnePerCategory(
        parseBacklog(utf8Text(raw)),
        stored.categories ?? DEFAULT_CATEGORIES,
      );

      if (items.length === 0) {
        await this.publisher.finish(run, ImproveRunStatus.Analyzed, {
          result: JSON.stringify({ ...stored, items: [] }),
          note: 'Анализ ничего не предложил',
        });
        await this.notifier.send('ℹ️ Анализ завершён: предложений нет');
        await this.storage.delete(file).catch(() => undefined);

        return;
      }

      run.result = JSON.stringify({ ...stored, items });

      let summary: string | null = null;

      if (stored.autoCreate) {
        try {
          summary = await this.issueFiling.fileProposals(run);
        } catch (error) {
          // The proposals exist; only the filing failed — the manual button can finish it.
          const note = `${items.length} предложений ждут проверки; автосоздание issues прервано: ${message(error)}`;

          await this.publisher.finish(run, ImproveRunStatus.Analyzed, {
            result: run.result,
            note,
          });
          await this.storage.delete(file).catch(() => undefined);
          await this.notifier.send(
            `⚠️ Анализ завершён, но issues созданы не все: ${message(error).slice(0, 200)}`,
          );

          return;
        }
      }

      if (summary && stored.autoStart) {
        summary += `; ${await this.startFiled(run)}`;
      }

      await this.publisher.finish(run, ImproveRunStatus.Analyzed, {
        result: run.result,
        note: summary ?? `${items.length} предложений ждут проверки`,
      });
      await this.storage.delete(file).catch(() => undefined);
      await this.notifier.send(
        `🔍 Анализ завершён: ${summary ?? `${items.length} предложений ждут проверки в Improve → Анализ`}`,
      );
    } catch (error) {
      await this.publisher.finish(run, ImproveRunStatus.Failed, {
        error: message(error),
      });
      await this.notifier.send(
        `🔴 Анализ не удался: ${message(error).slice(0, 200)}`,
      );
    }
  }

  // Starts a run for each filed proposal that has not been started yet. One
  // failing start (an issue already running, say) must not stop the others.
  private async startFiled(
    run: ImproveRun,
    only?: number[],
    model = run.model,
    contextId: number | null = null,
  ): Promise<string> {
    const stored = JSON.parse(run.result ?? '{}') as AnalysisResult;
    let started = 0;
    const failed: string[] = [];

    const todo = stored.items.filter(
      (item, index) =>
        (!only || only.includes(index)) && item.issueNumber && !item.started,
    );
    const outcomes = await this.startEach(
      run.userId,
      todo.map((item) => item.issueNumber as number),
      model,
      contextId,
    );

    todo.forEach((item, i) => {
      const outcome = outcomes[i];

      if (outcome.ok) {
        item.started = true;
        started += 1;
      } else {
        failed.push(`#${item.issueNumber}: ${outcome.error}`);
      }
    });

    run.result = JSON.stringify(stored);
    await this.runs.save(run);

    return `в работу: ${started}${failed.length ? `, не запущено: ${failed.join('; ')}` : ''}`;
  }

  // File the chosen proposals of a reviewed analysis and take them into work.
  async startItems(
    id: number,
    model: string,
    indices?: number[],
    contextId: number | null = null,
  ): Promise<ImproveRun> {
    this.requireConfigured();
    this.requireIssueModel(model);

    const run = await this.runs.findOne({ where: { id, kind: 'analysis' } });

    if (!run) throw new NotFoundException('Analysis run not found');
    if (run.status !== ImproveRunStatus.Analyzed) {
      throw new ConflictException('Анализ ещё не завершён');
    }

    const filed = await this.issueFiling.fileProposals(run, indices);

    // Use the model the user picked now, not the one the analysis ran with.
    run.note = `${filed}; ${await this.startFiled(run, indices, model, contextId)}`;

    return this.runs.save(run);
  }

  // Starts runs a few at a time; one failing start never stops the others. Outcomes keep input order.
  // Blocking runs are looked up in one query, and issues come from the cached open-issue list when it has them.
  private async startEach(
    userId: number,
    numbers: number[],
    model: string,
    contextId: number | null = null,
  ): Promise<
    (
      | { ok: true; number: number }
      | { ok: false; number: number; error: string }
    )[]
  > {
    const blocking = new Map<number, ImproveRun>();

    if (numbers.length) {
      const found = await this.runs.find({
        where: {
          kind: 'issue',
          issueNumber: In(numbers),
          status: In([...ACTIVE_RUN_STATUSES, ImproveRunStatus.PrOpen]),
        },
      });

      for (const run of found) {
        if (run.issueNumber != null && !blocking.has(run.issueNumber))
          blocking.set(run.issueNumber, run);
      }
    }

    // Only open, non-PR issues are cached: anything else is fetched and checked as before.
    const cached = new Map<number, IssueInfo>();

    for (const list of this.openIssues.freshValues()) {
      for (const issue of list) cached.set(issue.number, issue);
    }

    return mapInBatches(numbers, START_CONCURRENCY, async (number) => {
      const blocked = blocking.get(number);

      if (blocked)
        return { ok: false as const, number, error: blockedMessage(blocked) };

      const issue = cached.get(number);

      try {
        await this.startRun(userId, number, model, 'manual', null, contextId, {
          issue: issue && { ...issue, isPull: false },
        });

        return { ok: true as const, number };
      } catch (error) {
        return { ok: false as const, number, error: message(error) };
      }
    });
  }

  // Several issues into work at once; each is independent.
  async startMany(
    userId: number,
    issueNumbers: number[],
    model: string,
    contextId: number | null = null,
  ): Promise<{ started: number[]; skipped: string[] }> {
    this.requireConfigured();
    this.requireIssueModel(model);

    const outcomes = await this.startEach(
      userId,
      issueNumbers,
      model,
      contextId,
    );
    const started: number[] = [];
    const skipped: string[] = [];

    for (const outcome of outcomes) {
      if (outcome.ok) started.push(outcome.number);
      else skipped.push(`#${outcome.number}: ${outcome.error}`);
    }

    return { started, skipped };
  }

  // ---------------------------------------------------------------- helpers

  requireConfigured(): void {
    if (!this.github.isReady()) {
      throw new BadRequestException(
        'GitHub не настроен: задайте GITHUB_REPO и LOOP_GITHUB_TOKEN на bridge',
      );
    }
  }

  requireModel(model: string): void {
    requireImproveModel(model);
  }

  // An issue run may also take 'auto': the model router picks when the run is prepared. Analysis, repair and chat fixes may not — they
  // are not sized by a task text, so they keep a model the owner names.
  requireIssueModel(model: string): void {
    if (model !== 'auto') this.requireModel(model);
  }

  private log(
    level: 'info' | 'warn' | 'error',
    event: string,
    text: string,
    meta: Record<string, unknown>,
  ): void {
    void this.appLogs.record({
      level,
      source: 'loop',
      event,
      message: text,
      meta,
    });
  }
}

const START_CONCURRENCY = 3;

type PrecheckedIssue = { issue?: IssueInfo & { isPull: boolean } };

function blockedMessage(blocking: ImproveRun): string {
  return blocking.status === ImproveRunStatus.PrOpen
    ? `Для задачи #${blocking.issueNumber} уже открыт PR #${blocking.prNumber}`
    : `Задача #${blocking.issueNumber} уже выполняется`;
}

export { message, PR_LABEL };
