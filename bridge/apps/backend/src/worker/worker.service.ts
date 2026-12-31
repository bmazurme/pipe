import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  claimEligibilitySql,
  whyWorkerCannotRun,
  workerHasCapability,
} from './worker-eligibility';
import type { Response } from 'express';
import { InjectRepository } from '@nestjs/typeorm';
import {
  In,
  IsNull,
  LessThan,
  MoreThan,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';

import { ContextUsageRegistry } from '../context/context-usage';
import { ContextService } from '../context/context.service';
import { AppLogService } from '../logs/app-log.service';
import { StorageService } from '../storage/storage.service';
import {
  StoredFile,
  StoredFileDirection,
} from '../storage/entities/stored-file.entity';
import { isWorkerCapability } from './capabilities';
import { MAX_JOB_LOG_CHARS, jobLogTruncationMarker } from './worker.limits';
import { CodexCredentialsService } from './codex-credentials.service';
import { runsOnCodex } from './codex-models';
import { ClaudeCredentialsService } from './claude-credentials.service';
import {
  clock,
  isClaudeModel,
  planJob,
  resetAfterFailure,
  type Urgency,
} from './limit-planner';
import { CreateJobDto } from './dto/create-job.dto';
import { reviewRoundsOf, whyReviewerUnusable } from './review-model';
import {
  isProviderUnavailable,
  whyFallbackChainInvalid,
} from './model-fallback';
import { UpdateJobStatusDto } from './dto/update-job-status.dto';
import {
  CLAUDE_JOB_MODELS,
  Job,
  JobModel,
  JobStatus,
  ReviewState,
} from './entities/job.entity';
import { FailureSummary, groupFailures } from './failure-summary';
import {
  infraFailureWhere,
  isInfraFailure,
  isRetryableFailure,
  TRANSIENT_RETRY_DELAY_MS,
  WORKER_RECENT_MS,
} from './infra-failure';
import { JobFinishNotifier } from './job-finish-notifier';
import { logJobOutcome } from './job-outcome-log';
import { assertRunnableParcel } from './parcel-check';
import { JobSweepService } from './job-sweep.service';
import { Worker } from './entities/worker.entity';
import {
  isProviderModel,
  ProviderCredentialsService,
} from './provider-credentials.service';
import {
  buildRunHistory,
  FINISHED_STATUSES,
  LOG_TAIL_CHARS,
} from './run-history';
import { touchWorker } from './worker-touch';
import { WorkerHeartbeatService } from './worker-heartbeat.service';

const ENCRYPTED_SUFFIX = '.enc';

// The most a job's whole time limit (launch limit + extensions) can reach.
const MAX_TOTAL_TIMEOUT_SEC = 6 * 3600;

// More than the history keeps, so a few unreadable rows cannot starve it.
const HISTORY_LOOKUP = 12;

// What identifies "the same task" across runs: a pipeline parcel's own key (stable for an
// issue however many times it is re-pushed), else the plain file itself.
function taskKeyOf(sourceFile: { id: number; taskKey: string | null }): string {
  return sourceFile.taskKey ?? `file:${sourceFile.id}`;
}

export type JobStatusRow = Pick<
  Job,
  'id' | 'userId' | 'status' | 'resultFileId' | 'errorMessage'
> &
  // Read by findStatuses only (A9 tells a task failure from a lost worker with it).
  Partial<Pick<Job, 'failureKind'>>;

// What a Claude run that Anthropic refused prints (e.g. "Failed to authenticate. API Error: 403 Request not allowed").
// Also covers an organization that has disabled Claude subscription access.
export const AUTH_FAILURE_PATTERN =
  /Failed to authenticate|\b401\b|\b403\b.*Request not allowed|has disabled Claude subscription access/i;

// The reviewer's words kept on the job (Job.reviewSummary).
export const MAX_REVIEW_SUMMARY_CHARS = 4000;

// R10: how many times one parcel may be put back after a plan limit (each round waits for a reset, so this is days, not a loop).
export const MAX_LIMIT_ROUNDS = 3;

// The later of two moments (either may be absent).
function laterOf(a: Date | null, b: Date | undefined): Date | null {
  if (!b) return a;

  return a && a.getTime() > b.getTime() ? a : b;
}

export const DEFAULT_JOBS_PAGE = 200;
export const MAX_JOBS_PAGE = 500;

// A managed worker asking again within this window of its claim gets the same job back (see claim()).
const REDELIVER_CLAIMED_WITHIN_MS = 2 * 60 * 1000;

@Injectable()
export class WorkerService implements OnModuleInit {
  private readonly logger = new Logger(WorkerService.name);

  constructor(
    @InjectRepository(Job)
    private readonly jobRepository: Repository<Job>,
    private readonly storageService: StorageService,
    private readonly claudeCredentialsService: ClaudeCredentialsService,
    private readonly heartbeatService: WorkerHeartbeatService,
    private readonly contextService: ContextService,
    @InjectRepository(Worker)
    private readonly workerRepository: Repository<Worker>,
    private readonly providerCredentialsService: ProviderCredentialsService,
    private readonly jobSweep: JobSweepService,
    private readonly contextUsage: ContextUsageRegistry,
    private readonly finishNotifier: JobFinishNotifier,
    @Optional() private readonly appLogs?: AppLogService,
    @Optional() private readonly codexCredentials?: CodexCredentialsService,
  ) {
    this.jobSweep.onJobsLost = async (jobs) => {
      for (const job of jobs) {
        try {
          await this.afterJobFailed(job);
        } catch (err) {
          this.logger.warn(
            `Post-failure handling of lost job ${job.id} failed: ${String(err)}`,
          );
        }
      }
    };
  }

  /** Re-queue chain for a failed job; if nothing was re-queued, send the opt-in end message. */
  private async afterJobFailed(job: Job): Promise<void> {
    const requeued =
      (await this.retryAfterInfraFailure(job)) ??
      (await this.fallbackAfterProviderFailure(job)) ??
      (await this.requeueAfterLimit(job));

    if (!requeued) {
      await this.finishNotifier.notify(job);
    }
  }

  onModuleInit(): void {
    this.contextUsage.register({
      lastUseByName: (userId) => this.lastContextUseByName(userId),
    });
  }

  // A job that failed for a reason that says nothing about the task — the worker stopped or was lost, the network failed, or the provider had a
  // bad moment (R4: isRetryableFailure) — is queued once more automatically. Once per parcel (an earlier automatic retry, or an earlier
  // infrastructure failure, on the same parcel means this already was the retry), so a crash-looping worker cannot requeue forever; a real
  // error (a failed check, a refusal, a limit) is never retried. The retry is marked (`autoRetryOfId`), waits a minute when the cause may still
  // be going on, and is kept off the worker that failed it while another one could take it. Never throws; returns the new job, if any.
  async retryAfterInfraFailure(job: Job): Promise<Job | null> {
    if (
      job.status !== JobStatus.Failed ||
      job.sourceFileId === null ||
      !isRetryableFailure(job)
    ) {
      return null;
    }

    try {
      const earlier = await this.jobRepository.count({
        where: [
          ...infraFailureWhere({
            sourceFileId: job.sourceFileId,
            id: Not(job.id),
          }),
          { sourceFileId: job.sourceFileId, autoRetryOfId: Not(IsNull()) },
        ],
      });

      if (earlier > 0) return null;

      // The cause may still be going on (the provider's bad moment, a network blip): wait a little. A worker that went away is not waited for.
      const waits = job.failureKind === 'network' || !isInfraFailure(job);
      const notBefore = waits
        ? new Date(Date.now() + TRANSIENT_RETRY_DELAY_MS)
        : undefined;
      const avoid = await this.workerToAvoid(job);
      const retried = await this.retry(job.id, job.userId, notBefore);

      await this.jobRepository.update(retried.id, {
        autoRetryOfId: job.id,
        avoidWorkerId: avoid,
      });
      retried.autoRetryOfId = job.id;
      retried.avoidWorkerId = avoid;

      void this.appLogs?.record({
        level: 'info',
        source: 'job',
        event: 'job.auto_retried',
        message: `Job ${job.id} failed for a reason that is not the task's (${job.failureKind ?? 'provider error'}) and was re-queued as job ${retried.id}${avoid !== null ? ' (not on the same worker)' : ''}`,
        meta: {
          jobId: job.id,
          retryJobId: retried.id,
          model: job.model,
          reason: job.failureKind ?? 'transient',
          ...(avoid !== null ? { avoidWorkerId: avoid } : {}),
        },
      });

      return retried;
    } catch (error) {
      this.logger.warn(
        `Automatic retry of job ${job.id} skipped: ${error instanceof Error ? error.message : String(error)}`,
      );

      return null;
    }
  }

  // The chain of spare models (Job.fallbackModels): a job that failed because its provider refused or ran out (isProviderUnavailable — a limit, no
  // credit, a rejected key, or a provider that stayed down after the automatic retry) is started over on the next model of the chain as a NEW job
  // that carries the rest of it, so the chain is as long as its list and cannot circle. A model that cannot run (a Codex model with no usable
  // sign-in) is skipped. Never throws; returns the new job, if any.
  async fallbackAfterProviderFailure(job: Job): Promise<Job | null> {
    const chain = job.fallbackModels ?? [];

    if (
      job.status !== JobStatus.Failed ||
      job.sourceFileId === null ||
      chain.length === 0 ||
      !isProviderUnavailable(job)
    ) {
      return null;
    }

    for (let index = 0; index < chain.length; index++) {
      const next = chain[index];
      const rest = chain.slice(index + 1);

      let retried: Job;

      try {
        if (
          runsOnCodex(next) &&
          this.codexCredentials &&
          !(await this.codexCredentials.hasUsable(job.userId))
        ) {
          continue;
        }

        retried = await this.retry(job.id, job.userId, undefined, {
          model: next,
          dropCredentials: true,
        });
      } catch (error) {
        this.logger.warn(
          `Fallback of job ${job.id} to ${next} skipped: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }

      // The new job exists: from here on nothing may start a second one, so a failure of the bookkeeping is only logged.
      try {
        await this.jobRepository.update(retried.id, {
          fallbackModels: rest.length > 0 ? rest : null,
          fallbackOfId: job.id,
        });
        retried.fallbackModels = rest.length > 0 ? rest : null;
        retried.fallbackOfId = job.id;
        await this.appendLog(
          retried.id,
          job.userId,
          `[bridge] Задание #${job.id} (${job.model}) не выполнено из-за провайдера — задачу взяла запасная модель ${next}${rest.length > 0 ? ` (дальше по цепочке: ${rest.join(', ')})` : ''}.\n`,
        );
      } catch (error) {
        this.logger.warn(
          `Fallback of job ${job.id} to ${next}: could not mark job ${retried.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      void this.appLogs?.record({
        level: 'warn',
        source: 'job',
        event: 'job.model_fallback',
        message: `Job ${job.id} (${job.model}) failed on its provider and was started over on ${next} as job ${retried.id}`,
        meta: {
          jobId: job.id,
          retryJobId: retried.id,
          model: job.model,
          newModel: next,
          remaining: rest,
        },
      });

      return retried;
    }

    return null;
  }

  // The worker that failed a job, when ANOTHER worker could take the retry right now (switched on, polled lately, allowed to run the model) — then
  // the retry is kept off the first one. With no other worker to go to, nothing is avoided: the retry would only wait for nothing. A job pinned to
  // a worker stays with it.
  private async workerToAvoid(job: Job): Promise<number | null> {
    if (job.workerId == null || job.targetWorkerId != null) return null;

    const requiredCapability = isWorkerCapability(job.requiredCapability)
      ? job.requiredCapability
      : null;
    const others = await this.workerRepository.find({
      where: { userId: job.userId, enabled: true, id: Not(job.workerId) },
    });
    const now = Date.now();
    const another = others.some(
      (worker) =>
        worker.lastSeenAt !== null &&
        now - worker.lastSeenAt.getTime() < WORKER_RECENT_MS &&
        whyWorkerCannotRun(worker, { model: job.model, requiredCapability }) ===
          null,
    );

    return another ? job.workerId : null;
  }

  // Outbound "issue" parcels of one account that no job has picked up yet: unencrypted
  // (the only kind create() accepts), created on/after `since` and at least
  // `minAgeSeconds` ago (so a parcel still being uploaded is left alone). Parcels whose
  // task key starts with `excludeTaskKeyPrefix` are skipped.
  findUnstartedIssueParcels(
    userId: number,
    since: Date,
    minAgeSeconds: number,
    excludeTaskKeyPrefix?: string,
  ): Promise<StoredFile[]> {
    const query = this.jobRepository.manager
      .createQueryBuilder(StoredFile, 'f')
      .where('f.userId = :userId', { userId })
      .andWhere('f.createdAt >= :since', { since })
      .andWhere('f.createdAt < :cutoff', {
        cutoff: new Date(Date.now() - minAgeSeconds * 1000),
      })
      .andWhere('f.channel = :channel', { channel: 'issue' })
      .andWhere('f.direction = :direction', {
        direction: StoredFileDirection.Outbound,
      })
      .andWhere('f.originalName NOT LIKE :encrypted', {
        encrypted: `%${ENCRYPTED_SUFFIX}`,
      })
      .andWhere(
        (qb) =>
          `NOT EXISTS ${qb
            .subQuery()
            .select('1')
            .from(Job, 'j')
            .where('j.sourceFileId = f.id')
            .getQuery()}`,
      );

    if (excludeTaskKeyPrefix !== undefined) {
      query.andWhere('f.taskKey NOT LIKE :excludedTasks', {
        excludedTasks: `${excludeTaskKeyPrefix}%`,
      });
    }

    return query.orderBy('f.id', 'ASC').getMany();
  }

  // `carried` is for a retry: it reuses the original job's own snapshots, so the retry
  // runs with exactly the context and history the first attempt had, even if the saved
  // context was edited or deleted (or more runs happened) since.
  async create(
    userId: number,
    dto: CreateJobDto,
    carried?: {
      context?: { name: string; text: string };
      history?: { text: string; count: number } | null;
      notBefore?: Date;
    },
    // R10: who asked. Absent = a person did, through the API: nothing is held back or moved. An automatic caller says
    // 'deferrable'; the owner's own start from Improve says 'urgent' (it may move to a token with room, nothing more).
    urgency?: Urgency,
  ): Promise<Job> {
    const sourceFile = await this.storageService.findOwned(
      dto.sourceFileId,
      userId,
    );

    if (sourceFile.originalName.endsWith(ENCRYPTED_SUFFIX)) {
      throw new BadRequestException(
        'Worker only accepts unencrypted parcels — this file is encrypted',
      );
    }

    assertRunnableParcel(await this.storageService.readBytes(sourceFile));

    if (dto.claudeCredentialId !== undefined) {
      const token = await this.claudeCredentialsService.resolveToken(
        dto.claudeCredentialId,
        userId,
      );
      if (token === null) {
        throw new BadRequestException('Claude credential not found');
      }
    }

    // A Codex job runs only on one of the account's ChatGPT sign-ins: without any it would wait in the queue forever.
    if (
      runsOnCodex(dto.model) &&
      this.codexCredentials &&
      !(await this.codexCredentials.hasUsable(userId))
    ) {
      throw new BadRequestException(
        'Нет рабочего входа Codex: загрузите auth.json (codex login → Sign in with ChatGPT) на странице Worker',
      );
    }

    // Any other server is chosen only by its key, so there is no "the account's first" to fall back on.
    if (
      dto.model === JobModel.Custom &&
      dto.providerCredentialId === undefined
    ) {
      throw new BadRequestException(
        'A custom model needs the key of the server to run on',
      );
    }

    if (dto.providerCredentialId !== undefined) {
      if (
        !isProviderModel(dto.model) ||
        !(await this.providerCredentialsService.existsFor(
          dto.providerCredentialId,
          userId,
          dto.model,
        ))
      ) {
        throw new BadRequestException(
          'Provider credential not found for this model',
        );
      }
    }

    // Pinned to one worker: it must be the owner's, switched on, and allowed to run this model — otherwise the job
    // would sit in the queue for ever. Not pinned (the default) = whichever suitable worker is free first.
    if (dto.targetWorkerId !== undefined) {
      const target = await this.workerRepository.findOneBy({
        id: dto.targetWorkerId,
        userId,
      });

      if (!target) {
        throw new BadRequestException('Worker not found');
      }
      const key =
        dto.model === JobModel.Custom && dto.providerCredentialId !== undefined
          ? await this.providerCredentialsService.findForCheck(
              dto.providerCredentialId,
              userId,
            )
          : null;
      const why = whyWorkerCannotRun(target, {
        model: dto.model,
        requiredCapability: dto.requiredCapability,
        allowedWorkerIds: key?.allowedWorkerIds ?? null,
      });

      if (why !== null) {
        throw new BadRequestException(why);
      }
    }

    // The second model that will check the result (worker/src/review.ts): it must be able to run, and be another model than the one doing the task.
    if (dto.reviewModel !== undefined) {
      const why = whyReviewerUnusable(
        { model: dto.model, providerCredentialId: dto.providerCredentialId },
        {
          model: dto.reviewModel,
          providerCredentialId: dto.reviewProviderCredentialId,
        },
      );

      if (why !== null) {
        throw new BadRequestException(why);
      }

      if (
        dto.reviewProviderCredentialId !== undefined &&
        (!isProviderModel(dto.reviewModel) ||
          !(await this.providerCredentialsService.existsFor(
            dto.reviewProviderCredentialId,
            userId,
            dto.reviewModel,
          )))
      ) {
        throw new BadRequestException(
          'Provider credential not found for the review model',
        );
      }
    } else if (
      dto.reviewProviderCredentialId !== undefined ||
      dto.reviewMaxRounds !== undefined
    ) {
      throw new BadRequestException(
        'reviewProviderCredentialId and reviewMaxRounds need a reviewModel',
      );
    }

    // The spare models that take the task over when the main one's provider refuses or runs out (model-fallback.ts).
    if (dto.fallbackModels !== undefined && dto.fallbackModels.length > 0) {
      const why = whyFallbackChainInvalid(dto.model, dto.fallbackModels);

      if (why !== null) {
        throw new BadRequestException(why);
      }
    }

    // Nothing is attached unless the owner chose a context; a chosen one is copied onto
    // the job (see Job.contextText) rather than referenced.
    const context =
      carried?.context ??
      (dto.contextId !== undefined
        ? await this.contextService
            .findOwned(dto.contextId, userId)
            .then((found) => ({ name: found.name, text: found.content }))
        : undefined);

    const taskKey = taskKeyOf(sourceFile);
    const history =
      carried !== undefined
        ? (carried.history ?? null)
        : dto.includeHistory
          ? await this.runHistory(userId, taskKey)
          : null;

    const plan = await this.planForLimits(userId, dto, urgency);
    const notBefore = laterOf(
      dto.notBefore ?? carried?.notBefore ?? null,
      plan.until,
    );

    return this.jobRepository.save({
      userId,
      sourceFileId: sourceFile.id,
      taskKey,
      contextName: context?.name ?? null,
      contextText: context?.text ?? null,
      historyText: history?.text ?? null,
      historyCount: history?.count ?? null,
      model: dto.model,
      claudeCredentialId: plan.credentialId ?? dto.claudeCredentialId ?? null,
      providerCredentialId: dto.providerCredentialId ?? null,
      targetWorkerId: dto.targetWorkerId ?? null,
      requiredCapability: dto.requiredCapability ?? null,
      timeoutSec: dto.timeoutSec ?? null,
      notifyOnFinish: dto.notifyOnFinish === true,
      fallbackModels:
        dto.fallbackModels !== undefined && dto.fallbackModels.length > 0
          ? dto.fallbackModels
          : null,
      reviewModel: dto.reviewModel ?? null,
      reviewProviderCredentialId: dto.reviewProviderCredentialId ?? null,
      reviewMaxRounds:
        dto.reviewModel !== undefined
          ? reviewRoundsOf(dto.reviewMaxRounds)
          : null,
      resultPublicKey: dto.resultPublicKey ?? null,
      notBefore,
      deferrable: urgency === 'deferrable',
      ...(plan.note ? { logs: `[bridge] ${plan.note}\n` } : {}),
      status: JobStatus.Queued,
    });
  }

  // R10: what the Claude plan's limits say about this job, before it is queued (limit-planner.ts). Never throws and never blocks the
  // job: whatever goes wrong here, the job is made as it would have been. `LIMIT_PLANNER=off` switches it off.
  private async planForLimits(
    userId: number,
    dto: Pick<CreateJobDto, 'model' | 'claudeCredentialId'>,
    urgency: Urgency | undefined,
  ): Promise<{ credentialId?: number; until?: Date; note?: string }> {
    if (
      urgency === undefined ||
      process.env.LIMIT_PLANNER === 'off' ||
      !isClaudeModel(dto.model)
    ) {
      return {};
    }

    try {
      const decision = planJob({
        model: dto.model,
        urgency,
        // The owner's own pick is binding; for an automatic job it is only where it would go first.
        ...(urgency === 'urgent'
          ? { pinnedCredentialId: dto.claudeCredentialId ?? null }
          : { preferredCredentialId: dto.claudeCredentialId ?? null }),
        tokens: await this.claudeCredentialsService.planTokens(userId),
      });

      if (decision.action === 'switch') {
        this.recordPlan(
          userId,
          'job.limit_switched',
          decision.reason,
          dto.model,
        );

        return { credentialId: decision.credentialId, note: decision.reason };
      }

      if (decision.action === 'defer') {
        const note = `${decision.reason} (до ${clock(decision.until)}; «Запустить сейчас» снимает отсрочку)`;

        this.recordPlan(userId, 'job.limit_deferred', note, dto.model);

        return { until: decision.until, note };
      }

      if (decision.warning) {
        const note = `${decision.warning}${decision.alternativeModel ? `; ${decision.alternativeModel} свободна — выберите её, если срочно` : ''}`;

        this.recordPlan(userId, 'job.limit_warned', note, dto.model);

        return { note };
      }
    } catch (error) {
      this.logger.warn(
        `Limit planner skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return {};
  }

  private recordPlan(
    userId: number,
    event: string,
    message: string,
    model: string,
  ): void {
    void this.appLogs?.record({
      level: 'info',
      source: 'job',
      event,
      message,
      meta: { model, userId },
    });
  }

  // R10: a deferrable job that failed because the plan's limit was hit is put back for after the reset instead of staying failed — the
  // plan said so itself ("rejected", with the window's reset time), so the task is not at fault. At most MAX_LIMIT_ROUNDS times per
  // parcel, so a window that never frees cannot keep one parcel circling for ever. Never throws; returns the new job, if any.
  async requeueAfterLimit(job: Job): Promise<Job | null> {
    if (
      process.env.LIMIT_PLANNER === 'off' ||
      job.status !== JobStatus.Failed ||
      !job.deferrable ||
      job.sourceFileId === null ||
      job.usedClaudeCredentialId == null ||
      !isClaudeModel(job.model)
    ) {
      return null;
    }

    try {
      const until = resetAfterFailure(
        await this.claudeCredentialsService.limitsOf(
          job.usedClaudeCredentialId,
          job.userId,
        ),
      );

      if (!until) return null;

      const rounds = await this.jobRepository.count({
        where: {
          sourceFileId: job.sourceFileId,
          limitDeferredAt: Not(IsNull()),
        },
      });

      if (rounds >= MAX_LIMIT_ROUNDS) return null;

      const retried = await this.retry(job.id, job.userId, until);

      await this.jobRepository.update(job.id, { limitDeferredAt: new Date() });
      await this.appendLog(
        retried.id,
        job.userId,
        `[bridge] Задание #${job.id} упало на лимите плана Claude — поставлено заново до ${clock(until)}.\n`,
      );
      this.recordPlan(
        job.userId,
        'job.limit_requeued',
        `Job ${job.id} failed on the plan limit and was put back as job ${retried.id} until ${until.toISOString()}`,
        job.model,
      );

      return retried;
    } catch (error) {
      this.logger.warn(
        `Re-queue after limit of job ${job.id} skipped: ${error instanceof Error ? error.message : String(error)}`,
      );

      return null;
    }
  }

  // Runs a failed (or stopped) job again as a NEW job over the same parcel, model
  // and credential — the original stays as history, so its log and error remain
  // readable. The parcel is only consumed when a job succeeds, so a failed job's
  // source is still there; if it was removed since, create() says so.
  async retry(
    id: number,
    userId: number,
    notBefore?: Date,
    overrides: {
      model?: JobModel;
      claudeCredentialId?: number;
      providerCredentialId?: number;
      contextId?: number;
      withoutContext?: boolean;
      timeoutSec?: number;
      // Carry no stored credential over (a model that took over from one whose key just ran out does not start with that key).
      dropCredentials?: boolean;
    } = {},
  ): Promise<Job> {
    const job = await this.findOwned(id, userId);

    if (
      job.status !== JobStatus.Failed &&
      job.status !== JobStatus.Cancelled &&
      job.status !== JobStatus.Succeeded
    ) {
      throw new ConflictException(
        `Only a finished job can be run again — this one is ${job.status}`,
      );
    }

    if (job.sourceFileId === null) {
      throw new ConflictException('The source parcel was already consumed');
    }

    // The pin only while that worker is still there, switched on and allowed to run the model; otherwise any free one.
    const pinned =
      job.targetWorkerId !== null
        ? await this.workerRepository.findOneBy({
            id: job.targetWorkerId,
            userId,
            enabled: true,
          })
        : null;
    const model = overrides.model ?? job.model;
    const requiredCapability = isWorkerCapability(job.requiredCapability)
      ? job.requiredCapability
      : null;
    // A stored credential only fits the family (Claude / one provider) it was made for.
    const claudeCredentialId =
      overrides.claudeCredentialId ??
      (!isProviderModel(model) && overrides.dropCredentials !== true
        ? job.claudeCredentialId
        : null);
    const providerCredentialId =
      overrides.providerCredentialId ??
      (model === job.model && overrides.dropCredentials !== true
        ? job.providerCredentialId
        : null);
    const key =
      model === JobModel.Custom && providerCredentialId !== null
        ? await this.providerCredentialsService.findForCheck(
            providerCredentialId,
            userId,
          )
        : null;
    const pinUsable =
      pinned !== null &&
      whyWorkerCannotRun(pinned, {
        model,
        requiredCapability,
        allowedWorkerIds: key?.allowedWorkerIds ?? null,
      }) === null;
    // A context chosen for the retry replaces the job's snapshot.
    const context =
      overrides.contextId !== undefined
        ? await this.contextService
            .findOwned(overrides.contextId, userId)
            .then((found) => ({ name: found.name, text: found.content }))
        : overrides.withoutContext
          ? undefined
          : job.contextText !== null && job.contextName !== null
            ? { name: job.contextName, text: job.contextText }
            : undefined;
    const retried = await this.create(
      userId,
      {
        sourceFileId: job.sourceFileId,
        model,
        ...(claudeCredentialId !== null ? { claudeCredentialId } : {}),
        ...(providerCredentialId !== null ? { providerCredentialId } : {}),
        ...(pinUsable ? { targetWorkerId: pinned.id } : {}),
        ...(requiredCapability !== null ? { requiredCapability } : {}),
        ...(overrides.timeoutSec !== undefined
          ? { timeoutSec: overrides.timeoutSec }
          : job.timeoutSec != null
            ? { timeoutSec: job.timeoutSec }
            : {}),
        ...(job.notifyOnFinish ? { notifyOnFinish: true } : {}),
        // The check by a second model stays with the task when it is run again — unless the retry moved to the reviewer's own model.
        ...(job.reviewModel !== null && job.reviewModel !== model
          ? {
              reviewModel: job.reviewModel,
              ...(job.reviewProviderCredentialId !== null
                ? { reviewProviderCredentialId: job.reviewProviderCredentialId }
                : {}),
              ...(job.reviewMaxRounds !== null
                ? { reviewMaxRounds: job.reviewMaxRounds }
                : {}),
            }
          : {}),
        ...(job.resultPublicKey
          ? { resultPublicKey: job.resultPublicKey }
          : {}),
      },
      {
        context,
        history:
          job.historyText !== null && job.historyCount !== null
            ? { text: job.historyText, count: job.historyCount }
            : null,
        notBefore,
      },
      // An automatic job stays automatic when it is run again (R10).
      job.deferrable ? 'deferrable' : undefined,
    );

    void this.appLogs?.record({
      level: 'info',
      source: 'job',
      event: 'job.retried',
      message: `Job ${job.id} retried as job ${retried.id}`,
      meta: {
        jobId: job.id,
        retryJobId: retried.id,
        model: job.model,
        ...(model !== job.model ? { newModel: model } : {}),
        ...(overrides.claudeCredentialId !== undefined
          ? { claudeCredentialId: overrides.claudeCredentialId }
          : {}),
        ...(overrides.providerCredentialId !== undefined
          ? { providerCredentialId: overrides.providerCredentialId }
          : {}),
      },
    });

    return retried;
  }

  // The finished runs of the same task (same parcel key), newest first, summarised.
  private async runHistory(
    userId: number,
    taskKey: string,
  ): Promise<{ text: string; count: number } | null> {
    // Only what the summary reads: a finished run's log can be megabytes and the
    // context/history texts tens of KB — the end of the log is all that is used.
    // CAST: an untyped parameter would make RIGHT(..., $n) ambiguous.
    const { entities, raw } = await this.jobRepository
      .createQueryBuilder('job')
      .select([
        'job.id',
        'job.model',
        'job.status',
        'job.errorMessage',
        'job.finishedAt',
      ])
      .addSelect(
        `RIGHT(COALESCE("job"."logs", ''), CAST(:logTail AS integer))`,
        'logsTail',
      )
      .where(
        '"job"."userId" = :userId AND "job"."taskKey" = :taskKey AND "job"."status" IN (:...statuses)',
        { userId, taskKey, statuses: FINISHED_STATUSES },
      )
      .setParameter('logTail', LOG_TAIL_CHARS)
      .orderBy('"job"."finishedAt"', 'DESC')
      .addOrderBy('"job"."id"', 'DESC')
      .limit(HISTORY_LOOKUP)
      .getRawAndEntities<{ logsTail: string | null }>();

    const earlier = entities.map((job, index) => {
      job.logs = raw[index]?.logsTail ?? '';

      return job;
    });

    return buildRunHistory(earlier);
  }

  // How many earlier runs of this parcel's task could be mixed in — for the launch form.
  async previewHistory(
    userId: number,
    sourceFileId: number,
  ): Promise<{ count: number }> {
    const sourceFile = await this.storageService.findOwned(
      sourceFileId,
      userId,
    );
    const history = await this.runHistory(userId, taskKeyOf(sourceFile));

    return { count: history?.count ?? 0 };
  }

  // The caller's jobs that finished (succeeded or failed) within the last `days` days, with the
  // failed ones grouped by normalized error.
  async failureSummary(userId: number, days: number): Promise<FailureSummary> {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const updatedAt = MoreThanOrEqual(since);
    const [failedRows, succeeded] = await Promise.all([
      this.jobRepository.find({
        where: { userId, status: JobStatus.Failed, updatedAt },
        select: {
          id: true,
          errorMessage: true,
          failureKind: true,
          updatedAt: true,
        },
      }),
      this.jobRepository.count({
        where: { userId, status: JobStatus.Succeeded, updatedAt },
      }),
    ]);

    return {
      total: succeeded + failedRows.length,
      failed: failedRows.length,
      groups: groupFailures(failedRows),
    };
  }

  // `updatedAfter` lets the frontend poll for only what changed since its last fetch instead of
  // the whole (ever-growing) history every few seconds — it merges the delta into what it already
  // has (see workerApi's listJobs). A job's `updatedAt` is bumped on every status/log/usage write
  // (plain .save()/.update() do this automatically; the few raw UPDATEs set it explicitly), so
  // nothing that changed can be missed; a hard-deleted job is handled by the frontend removing it
  // from its cache directly on delete, since a row that no longer exists can't appear in any filter.
  //
  // Without `updatedAfter` (the first fetch) the answer is only the newest `limit` jobs, and
  // `beforeId` pages to strictly older ones (ordered by id, which grows with createdAt).
  async findAllByUser(
    userId: number,
    updatedAfter?: Date,
    page: { limit?: number; beforeId?: number } = {},
  ): Promise<Job[]> {
    const limit = Math.min(
      Math.max(page.limit ?? DEFAULT_JOBS_PAGE, 1),
      MAX_JOBS_PAGE,
    );

    // `logs` is unbounded and appended on every worker flush, and a context or history
    // can be tens of KB — the list view needs none of them, so they are left out of the
    // SELECT (GET :id returns the logs; the context/history text only ever goes to the worker).
    const columns = this.jobRepository.metadata.columns
      .map((column) => column.propertyName as keyof Job)
      .filter(
        (name) =>
          name !== 'logs' && name !== 'contextText' && name !== 'historyText',
      );

    return this.jobRepository.find({
      select: columns,
      where: {
        userId,
        ...(updatedAfter ? { updatedAt: MoreThan(updatedAfter) } : {}),
        ...(!updatedAfter && page.beforeId !== undefined
          ? { id: LessThan(page.beforeId) }
          : {}),
      },
      ...(updatedAfter
        ? { order: { createdAt: 'DESC' as const } }
        : { order: { id: 'DESC' as const }, take: limit }),
    });
  }

  // For the Context page: the newest job per context name. Jobs keep only a snapshot of
  // the name, not the context's id, so this is what "last used" can be matched by.
  async lastContextUseByName(userId: number): Promise<Map<string, Date>> {
    const rows = await this.jobRepository
      .createQueryBuilder('job')
      .select('job.contextName', 'contextName')
      .addSelect('MAX(job.createdAt)', 'lastUsedAt')
      .where('job.userId = :userId', { userId })
      .andWhere('job.contextName IS NOT NULL')
      .groupBy('job.contextName')
      .getRawMany<{ contextName: string; lastUsedAt: Date | string }>();

    return new Map(
      rows.map((row) => [row.contextName, new Date(row.lastUsedAt)]),
    );
  }

  // Only the fields a status follower needs, for many jobs in one query: no logs, no
  // context/history text. The caller checks `userId` against its own owner.
  async findStatuses(ids: number[]): Promise<JobStatusRow[]> {
    if (ids.length === 0) return [];

    return this.jobRepository.find({
      where: { id: In(ids) },
      select: [
        'id',
        'userId',
        'status',
        'resultFileId',
        'errorMessage',
        'failureKind',
      ],
    });
  }

  // The newest job started over the same parcel after each of the given ones — what the Worker page's
  // "retry" creates (a new job, the old one stays as history). Keyed by the old job's id.
  async findRetriesOf(ids: number[]): Promise<Map<number, JobStatusRow>> {
    const retries = new Map<number, JobStatusRow>();

    if (ids.length === 0) return retries;

    const olds = await this.jobRepository.find({
      where: { id: In(ids) },
      select: ['id', 'userId', 'sourceFileId'],
    });
    const sources = olds.flatMap((job) =>
      job.sourceFileId === null ? [] : [job.sourceFileId],
    );

    if (sources.length === 0) return retries;

    const candidates = await this.jobRepository.find({
      where: { sourceFileId: In(sources) },
      select: [
        'id',
        'userId',
        'status',
        'resultFileId',
        'errorMessage',
        'sourceFileId',
      ],
      order: { id: 'DESC' },
    });

    for (const old of olds) {
      const newer = candidates.find(
        (job) =>
          job.sourceFileId === old.sourceFileId &&
          job.userId === old.userId &&
          job.id > old.id,
      );

      if (newer) retries.set(old.id, newer);
    }

    return retries;
  }

  async findOwned(id: number, userId: number): Promise<Job> {
    const job = await this.jobRepository.findOne({ where: { id, userId } });

    if (!job) {
      throw new NotFoundException('Job not found');
    }

    return job;
  }

  // The job dialog's poll: the same job GET :id returns, but only the log characters
  // after the first `logsFrom` ones, plus the whole log's length (so the caller can tell
  // when it shrank). Both are counted by Postgres in characters, not bytes. Skips the
  // context/history text (and so their decryption), which GET :id never returns anyway.
  async findOwnedWithLogsFrom(
    id: number,
    userId: number,
    logsFrom: number,
  ): Promise<{ job: Job; logsTail: string; logsLength: number }> {
    const columns = this.leanJobColumns();

    // CAST: an untyped parameter would make SUBSTRING(... FROM $n) pick the regex form.
    const { entities, raw } = await this.jobRepository
      .createQueryBuilder('job')
      .select(columns.map((name) => `job.${name}`))
      .addSelect(
        `SUBSTRING(COALESCE("job"."logs", '') FROM CAST(:logsStart AS integer))`,
        'logsTail',
      )
      .addSelect(`CHAR_LENGTH(COALESCE("job"."logs", ''))`, 'logsLength')
      .where('"job"."id" = :id AND "job"."userId" = :userId', {
        id,
        userId,
      })
      .setParameter('logsStart', logsFrom + 1)
      .getRawAndEntities<{ logsTail: string | null; logsLength: number }>();

    if (entities.length === 0) {
      throw new NotFoundException('Job not found');
    }

    return {
      job: entities[0],
      logsTail: raw[0]?.logsTail ?? '',
      logsLength: Number(raw[0]?.logsLength ?? 0),
    };
  }

  // Every Job column except the unbounded `logs` and the encrypted context/history
  // text — reading those costs a multi-MB transfer and two decryptions.
  private leanJobColumns(): (keyof Job)[] {
    return this.jobRepository.metadata.columns
      .map((column) => column.propertyName as keyof Job)
      .filter(
        (name) =>
          name !== 'logs' && name !== 'contextText' && name !== 'historyText',
      );
  }

  // Polled by the worker every few seconds while a job runs, so it reads only the
  // columns it answers with — never the unbounded `logs` or the context/history text.
  async getCancelState(
    id: number,
    userId: number,
  ): Promise<
    Pick<Job, 'id' | 'status' | 'cancelRequestedAt' | 'extraTimeoutSec'>
  > {
    const job = await this.jobRepository.findOne({
      select: {
        id: true,
        status: true,
        cancelRequestedAt: true,
        extraTimeoutSec: true,
      },
      where: { id, userId },
    });

    if (!job) {
      throw new NotFoundException('Job not found');
    }

    return job;
  }

  // Adds time to the limit of a job that is running right now (Claude models only). The worker picks the
  // new value up on its cancel-state poll. The total limit (launch limit + everything added) stays within
  // MAX_TOTAL_TIMEOUT_SEC; one conditional UPDATE so a job that finishes meanwhile is never touched.
  async extend(id: number, userId: number, minutes: number): Promise<Job> {
    const job = await this.findOwned(id, userId);

    if (!CLAUDE_JOB_MODELS.includes(job.model)) {
      throw new BadRequestException(
        'The time limit can only be extended for Claude jobs',
      );
    }

    if (job.status !== JobStatus.Claimed && job.status !== JobStatus.Running) {
      throw new BadRequestException(
        'Only a running job can be given more time',
      );
    }

    if (job.cancelRequestedAt) {
      throw new BadRequestException('The job is being stopped');
    }

    const worker = job.workerId
      ? await this.workerRepository.findOneBy({ id: job.workerId })
      : null;
    const baseSec = job.timeoutSec ?? worker?.jobTimeoutSec ?? 0;
    const nextExtra = (job.extraTimeoutSec ?? 0) + minutes * 60;

    if (baseSec + nextExtra > MAX_TOTAL_TIMEOUT_SEC) {
      throw new BadRequestException(
        `The total time limit cannot exceed ${MAX_TOTAL_TIMEOUT_SEC / 3600} h`,
      );
    }

    const [rows]: [Job[], number] = await this.jobRepository.query(
      `UPDATE jobs SET "extraTimeoutSec" = COALESCE("extraTimeoutSec", 0) + $1,
         logs = COALESCE(logs, '') || $2, "updatedAt" = now()
       WHERE id = $3 AND "userId" = $4 AND status IN ($5, $6)
         AND "cancelRequestedAt" IS NULL
         AND COALESCE("extraTimeoutSec", 0) = $7
       RETURNING *`,
      [
        minutes * 60,
        `\n[time limit extended by ${minutes} min by the owner]\n`,
        id,
        userId,
        JobStatus.Claimed,
        JobStatus.Running,
        job.extraTimeoutSec ?? 0,
      ],
    );

    if (rows.length === 0) {
      throw new ConflictException('The job changed meanwhile — try again');
    }

    return rows[0];
  }

  // Brings a delayed queued job forward: clears notBefore so the next claim can take it. It keeps its
  // createdAt place in the FIFO order. One conditional UPDATE so a job claimed meanwhile is never touched.
  async startNow(id: number, userId: number): Promise<Job> {
    const [rows]: [Job[], number] = await this.jobRepository.query(
      `UPDATE jobs SET "notBefore" = NULL, logs = COALESCE(logs, '') || $3,
         "updatedAt" = now()
       WHERE id = $1 AND "userId" = $2 AND status = $4 AND "notBefore" > now()
       RETURNING *`,
      [id, userId, '\n[запущена раньше срока]\n', JobStatus.Queued],
    );

    if (rows.length > 0) {
      return rows[0];
    }

    await this.findOwned(id, userId);
    throw new BadRequestException('Задача уже не ждёт запуска');
  }

  async remove(id: number, userId: number): Promise<void> {
    const job = await this.findOwned(id, userId);

    if (job.status === JobStatus.Claimed || job.status === JobStatus.Running) {
      throw new BadRequestException(
        `Cannot remove a job while it's ${job.status} — wait for it to finish`,
      );
    }

    await this.jobRepository.delete(job.id);
  }

  // Bulk clean-up: only this account's finished jobs older than `days`, and never one an Improve or Lab run still points at.
  async removeFinishedOlderThan(
    userId: number,
    days: number,
  ): Promise<{ removed: number }> {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const result = await this.jobRepository
      .createQueryBuilder()
      .delete()
      .from(Job)
      .where('"userId" = :userId', { userId })
      .andWhere('status IN (:...statuses)', {
        statuses: [JobStatus.Succeeded, JobStatus.Failed, JobStatus.Cancelled],
      })
      .andWhere('"finishedAt" < :cutoff', { cutoff })
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM improve_runs ir WHERE ir."jobId" = jobs.id)',
      )
      .andWhere(
        'NOT EXISTS (SELECT 1 FROM lab_runs lr WHERE lr."jobId" = jobs.id)',
      )
      .execute();

    return { removed: result.affected ?? 0 };
  }

  // Is there a worker of this account that is switched on and set up for `capability`? Used to refuse a run that could never start.
  async hasEnabledWorkerWith(
    userId: number,
    capability: string,
  ): Promise<boolean> {
    const workers = await this.workerRepository.find({
      where: { userId, enabled: true },
    });

    return workers.some((worker) => workerHasCapability(worker, capability));
  }

  // Claim-less liveness ping — a worker busy running one long job never
  // reaches claim() again, so without this it would look down after
  // STALE_AFTER_MS (see isWorkerOnline in worker-online.ts).
  async recordHeartbeat(userId: number, workerName: string): Promise<void> {
    await this.heartbeatService.record(userId, workerName);
  }

  // Atomically takes the oldest queued job for this account — the subquery's
  // FOR UPDATE SKIP LOCKED is what makes this safe against two worker
  // processes polling the same account at once (each gets a different row,
  // or nothing, never the same one).
  // `workerId` is set when the caller is a worker added in the UI (it authenticates with its own key); a worker on a
  // personal API key has none and is known only by the name it reports. Who may take what:
  //  - a managed worker: only while switched on, only the models it is set up for, jobs pinned to it or not pinned at
  //    all, and only one job at a time;
  //  - a legacy worker: only jobs that are not pinned to a specific worker.
  async claim(
    userId: number,
    workerName?: string,
    workerId?: number,
    unavailableCapabilities: readonly string[] = [],
  ): Promise<Job | null> {
    let name = workerName;
    let worker: Worker | null = null;

    if (workerId !== undefined) {
      worker = await this.workerRepository.findOneBy({ id: workerId, userId });

      // A deleted worker's key no longer authenticates, so this is only a race with its deletion.
      if (!worker) return null;

      name = worker.name;
      await touchWorker(this.workerRepository, worker.id, worker.lastSeenAt);

      // A job claimed moments ago and never started is most likely one whose claim response the worker lost
      // (a slow answer past its timeout): hand it back instead of sweeping it as lost. A worker sets `running`
      // itself as soon as it starts, so a restarted worker's `running` job is still swept below.
      if (worker.enabled && worker.jobsEnabled !== false) {
        const justClaimed = await this.jobRepository.findOne({
          where: {
            userId,
            workerId: worker.id,
            status: JobStatus.Claimed,
            claimedAt: MoreThan(
              new Date(Date.now() - REDELIVER_CLAIMED_WITHIN_MS),
            ),
          },
          order: { claimedAt: 'DESC' },
        });

        if (justClaimed) return justClaimed;
      }

      // It is asking for work, so it is idle: whatever it still "holds" is lost (the process was restarted).
      // Immediately — unlike a legacy name, a key belongs to exactly one process.
      await this.jobSweep.sweepManagedWorker(userId, worker.id);

      // Paused, or «chat only» (jobs switched off on the Worker page): nothing to take. Checked here too, not only in the worker
      // process — an older worker does not know the setting and keeps asking.
      if (!worker.enabled || worker.jobsEnabled === false) return null;
    } else if (workerName) {
      // Recorded unconditionally — this is the actual liveness signal (see
      // WorkerHeartbeatService): a worker polling an empty queue still proves
      // it's alive here even though nothing below changes a single Job row.
      await this.heartbeatService.record(userId, workerName);
      await this.jobSweep.sweepOrphansFor(userId, workerName);
    }

    // node-postgres's driver (via TypeORM's Repository.query) returns
    // [rows, affectedCount] for an UPDATE/INSERT/DELETE — even one with a
    // RETURNING clause — not a flat rows array the way a plain SELECT does.
    // Indexing straight into the result ([0]?.id) silently reads the rows
    // array itself as if it were the first row, always finding no `.id` and
    // reporting "nothing to claim" even though the UPDATE just committed.
    const params: unknown[] = [
      JobStatus.Claimed,
      name ?? null,
      JobStatus.Queued,
      userId,
      worker?.id ?? null,
    ];
    // A job that requires a capability goes only to a worker that has it; a legacy worker has none.
    const eligibility = claimEligibilitySql(
      worker ?? null,
      params,
      unavailableCapabilities,
    );

    const [rows]: [{ id: number }[], number] = await this.jobRepository.query(
      `UPDATE jobs SET status = $1, "claimedAt" = now(), "workerName" = $2, "workerId" = $5, "updatedAt" = now()
       WHERE id = (
         SELECT id FROM jobs WHERE status = $3 AND "userId" = $4 AND ("notBefore" IS NULL OR "notBefore" <= now())${eligibility}
         ORDER BY "createdAt" ASC LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       RETURNING id`,
      params,
    );

    const claimedId: number | undefined = rows[0]?.id;
    if (claimedId === undefined) return null;

    return this.jobRepository.findOneBy({ id: claimedId });
  }

  /** A job claimed a moment ago that cannot run now after all (a Codex job whose sign-in another claim took): back to the queue as it was. */
  async returnToQueue(id: number, userId: number): Promise<void> {
    await this.jobRepository.update(
      { id, userId, status: JobStatus.Claimed },
      {
        status: JobStatus.Queued,
        claimedAt: null,
        workerName: null,
        workerId: null,
      },
    );
  }

  // A worker added in the UI may only touch the jobs it holds (a personal API key keeps its account-wide reach).
  async assertHeldBy(
    id: number,
    userId: number,
    workerId: number | undefined,
  ): Promise<void> {
    if (workerId === undefined) return;

    // Only the ownership columns: this guard runs on every log flush, so it must not load
    // (and decrypt) the whole row with its growing log.
    const job = await this.jobRepository.findOne({
      select: { id: true, workerId: true },
      where: { id, userId },
    });

    if (!job) {
      throw new NotFoundException('Job not found');
    }

    if (job.workerId !== workerId) {
      throw new ForbiddenException('This job is not held by this worker');
    }
  }

  // The job a worker (or a personal API key) reports on, loaded once: 404 if it is not the caller's, 403 if held by another worker.
  async findHeld(
    id: number,
    userId: number,
    workerId: number | undefined,
  ): Promise<Job> {
    const job = await this.findOwned(id, userId);

    if (workerId !== undefined && job.workerId !== workerId) {
      throw new ForbiddenException('This job is not held by this worker');
    }

    return job;
  }

  async getSourceFile(id: number, userId: number): Promise<StoredFile> {
    const job = await this.findOwned(id, userId);

    if (job.sourceFileId === null) {
      throw new NotFoundException('The source parcel was already consumed');
    }

    return this.storageService.findOwned(job.sourceFileId, userId);
  }

  async getResultFile(id: number, userId: number): Promise<StoredFile> {
    const job = await this.findOwned(id, userId);

    if (job.resultFileId === null) {
      throw new NotFoundException('This job has no result yet');
    }

    return this.storageService.findOwned(job.resultFileId, userId);
  }

  // Sends a StoredFile to the client — kept here rather than making the controller reach into StorageService
  // itself for a single method call. `done` is res.download()'s callback.
  download(res: Response, file: StoredFile, done: (error?: Error) => void) {
    this.storageService.download(res, file, done);
  }

  // Stops a job. A queued job (no worker has it) is cancelled outright. One a
  // worker holds only gets a cancel *request*: the worker polls for it, kills its
  // run and confirms with status 'cancelled' — until then the job is "stopping".
  // `force` skips that wait for a worker that is gone and would never confirm.
  async cancel(id: number, userId: number, force = false): Promise<Job> {
    const job = await this.findOwned(id, userId);

    if (job.status === JobStatus.Cancelled) {
      return job;
    }

    if (job.status === JobStatus.Succeeded || job.status === JobStatus.Failed) {
      throw new ConflictException(
        `Job already ${job.status} — there is nothing to stop`,
      );
    }

    if (job.status === JobStatus.Queued || force) {
      const suffix = `\n[stopped by the owner${force && job.workerName ? ' (forced)' : ''}]\n`;

      // One conditional statement instead of load + save: a log chunk the worker
      // appended meanwhile is kept, and a job it just finished is never overwritten.
      // (Raw query result is [rows, affectedCount] — see claim().)
      const [rows]: [Job[], number] = await this.jobRepository.query(
        `UPDATE jobs SET status = $1, "finishedAt" = now(),
           "cancelRequestedAt" = COALESCE("cancelRequestedAt", now()),
           logs = COALESCE(logs, '') || $2, "updatedAt" = now()
         WHERE id = $3 AND "userId" = $4 AND status IN ($5, $6, $7)
         RETURNING *`,
        [
          JobStatus.Cancelled,
          suffix,
          id,
          userId,
          JobStatus.Queued,
          JobStatus.Claimed,
          JobStatus.Running,
        ],
      );

      if (rows.length > 0) {
        this.logJobCancelled(rows[0], force);

        return rows[0];
      }

      // Nothing matched: the job reached a final state since we loaded it.
      const current = await this.findOwned(id, userId);

      if (current.status === JobStatus.Cancelled) {
        return current;
      }

      throw new ConflictException(
        `Job already ${current.status} — there is nothing to stop`,
      );
    }

    // Claimed or running: ask the worker. Idempotent — a second click keeps the
    // original request time.
    await this.jobRepository
      .createQueryBuilder()
      .update(Job)
      .set({ cancelRequestedAt: () => 'COALESCE("cancelRequestedAt", now())' })
      .where('id = :id AND "userId" = :userId', { id, userId })
      .execute();

    return this.findOwned(id, userId);
  }

  private logJobCancelled(job: Job, forced: boolean): void {
    void this.appLogs?.record({
      level: 'warn',
      source: 'job',
      event: 'job.cancelled',
      message: `Job ${job.id} was stopped by the owner`,
      meta: { jobId: job.id, model: job.model, forced },
    });
  }

  async updateStatus(
    id: number,
    userId: number,
    dto: UpdateJobStatusDto,
  ): Promise<Job> {
    const job = await this.findOwned(id, userId);

    // A cancelled job is final: a worker that was still winding down must not
    // bring it back to running or turn it into a failure.
    if (job.status === JobStatus.Cancelled) {
      return job;
    }

    // A finished job is final — a late or duplicated report must not
    // overwrite its outcome.
    if (job.status === JobStatus.Succeeded || job.status === JobStatus.Failed) {
      throw new ConflictException(
        `Job is already ${job.status} — its status can no longer change`,
      );
    }

    job.status = dto.status;

    if (dto.status === JobStatus.Running && !job.startedAt) {
      job.startedAt = new Date();
    }

    if (dto.status === JobStatus.Failed) {
      job.errorMessage = dto.errorMessage ?? job.errorMessage;
      job.failureKind = dto.failureKind ?? job.failureKind ?? null;
      job.finishedAt = new Date();
    }

    if (dto.status === JobStatus.Cancelled) {
      job.finishedAt = new Date();
    }

    const saved = await this.jobRepository.save(job);

    if (
      dto.status === JobStatus.Failed &&
      saved.usedClaudeCredentialId != null &&
      AUTH_FAILURE_PATTERN.test(saved.errorMessage ?? '')
    ) {
      await this.claudeCredentialsService.markAuthFailed(
        saved.usedClaudeCredentialId,
        userId,
        saved.id,
      );
    }

    if (
      dto.status === JobStatus.Succeeded &&
      saved.usedClaudeCredentialId != null
    ) {
      await this.claudeCredentialsService.clearAuthFailed(
        saved.usedClaudeCredentialId,
        userId,
      );
    }

    if (dto.status === JobStatus.Failed) {
      logJobOutcome(this.appLogs, saved);
      await this.afterJobFailed(saved);
    }

    if (dto.status === JobStatus.Cancelled) {
      this.logJobCancelled(saved, false);
    }

    return saved;
  }

  async appendLog(id: number, userId: number, chunk: string): Promise<void> {
    // One atomic statement: no load (so no decrypting contextText/historyText and no
    // re-reading the whole log), and concurrent flushes cannot overwrite each other.
    const result = await this.jobRepository
      .createQueryBuilder()
      .update(Job)
      .set({
        // Append-only and capped: past the cap exactly one marker is stored, then appends are no-ops.
        logs: () =>
          'CASE WHEN CHAR_LENGTH(logs) >= :max OR RIGHT(logs, CHAR_LENGTH(CAST(:marker AS text))) = :marker THEN logs ' +
          'WHEN CHAR_LENGTH(logs) + CHAR_LENGTH(CAST(:chunk AS text)) > :max THEN logs || :marker ' +
          'ELSE logs || :chunk END',
        updatedAt: () => 'now()',
      })
      .where('id = :id AND "userId" = :userId', { id, userId })
      .setParameter('chunk', chunk)
      .setParameter('max', MAX_JOB_LOG_CHARS)
      .setParameter('marker', jobLogTruncationMarker())
      .execute();

    if (!result.affected) {
      throw new NotFoundException('Job not found');
    }
  }

  // What a run that hit its time limit had already produced. Stored unaddressed (no taskKey/direction) so
  // sync's pull-issue and reports' Subscription never take it for a real result; the status stays as it
  // is and the source parcel is kept, so the owner can still retry the job.
  // What the worker says the check of this job ended with (worker/src/review.ts). Written once, by the worker that holds the job; a text from a
  // model, so capped. Never changes the job's status: the check is a note on the result, not a gate bridge enforces.
  async setReview(
    id: number,
    userId: number,
    workerId: number | undefined,
    review: { state: ReviewState; rounds: number; summary: string },
  ): Promise<void> {
    const job = await this.findHeld(id, userId, workerId);

    if (job.reviewModel === null) {
      throw new ConflictException('This job was not set up for a check');
    }

    await this.jobRepository.update(
      { id, userId },
      {
        reviewState: review.state,
        reviewRounds: review.rounds,
        reviewSummary: review.summary.slice(0, MAX_REVIEW_SUMMARY_CHARS),
      },
    );
  }

  async setPartialResult(
    id: number,
    userId: number,
    file: Express.Multer.File,
  ): Promise<void> {
    const job = await this.jobRepository.findOne({
      where: { id, userId },
      select: ['id', 'userId', 'status'],
    });

    if (!job) {
      throw new NotFoundException('Job not found');
    }

    if (job.status === JobStatus.Cancelled) {
      throw new ConflictException(
        'Job was stopped — its result is not accepted',
      );
    }

    const stored = await this.storageService.create(userId, file, {});

    await this.jobRepository.update(
      { id, userId },
      { resultFileId: stored.id },
    );
  }

  async setResult(
    id: number,
    userId: number,
    file: Express.Multer.File,
  ): Promise<Job> {
    // Lean: the returned job carries no `logs`/context/history — the result
    // response never sends them back.
    const job = await this.jobRepository.findOne({
      where: { id, userId },
      select: this.leanJobColumns(),
    });

    if (!job) {
      throw new NotFoundException('Job not found');
    }

    if (job.status === JobStatus.Cancelled) {
      throw new ConflictException(
        'Job was stopped — its result is not accepted',
      );
    }

    // Null only if a result is reported twice for a job whose pipeline
    // parcel the first report already consumed — the result is then simply
    // stored unaddressed rather than failing the report.
    const sourceFile =
      job.sourceFileId === null
        ? null
        : await this.storageService.findOwned(job.sourceFileId, userId);

    // Propagates the source parcel's own addressing (IMPROVEMENTS_TECH.md
    // 2.3) onto the result, when it had any — lets sync's pull-issue and
    // reports' Subscription find a Worker-job result the same way they'd
    // find agent-runner's own, instead of a Worker job only ever being
    // retrievable through the Worker page. Purely additive: a job run
    // against a plain (non-issue) source still produces an unaddressed
    // result, exactly as before.
    const stored = await this.storageService.create(
      userId,
      file,
      sourceFile?.taskKey
        ? {
            channel: sourceFile.channel ?? undefined,
            taskKey: sourceFile.taskKey,
            direction: StoredFileDirection.Result,
          }
        : {},
    );

    const changes: Partial<
      Pick<Job, 'resultFileId' | 'status' | 'finishedAt' | 'sourceFileId'>
    > = {
      resultFileId: stored.id,
      status: JobStatus.Succeeded,
      finishedAt: new Date(),
    };

    // A pipeline parcel (addressed by taskKey) is single-use: once its job
    // has succeeded it has been taken and acted on, so it must not linger in
    // the mailbox. A plain file the user uploaded by hand has no taskKey and
    // is left alone — they may well run it again. Saved first and deleted
    // best-effort after: a failed delete costs some clutter, never a result.
    const consumed = sourceFile?.taskKey ? sourceFile : null;

    if (consumed) {
      changes.sourceFileId = null;
    }

    // A targeted UPDATE: `save` would re-select the whole row (log included)
    // just to diff these few columns.
    await this.jobRepository.update({ id, userId }, changes);
    const saved: Job = Object.assign(job, changes);

    if (saved.usedClaudeCredentialId != null) {
      try {
        await this.claudeCredentialsService.clearAuthFailed(
          saved.usedClaudeCredentialId,
          userId,
        );
      } catch (error) {
        this.logger.warn(
          `Failed to clear rejected mark of Claude token ${saved.usedClaudeCredentialId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    logJobOutcome(this.appLogs, saved);
    // Not awaited: a slow Telegram must not hold up the worker's result upload.
    // notify() catches and logs its own errors.
    void this.finishNotifier.notify(saved);

    if (consumed) {
      try {
        await this.storageService.delete(consumed);
      } catch (error) {
        this.logger.warn(
          `Failed to delete consumed source parcel ${consumed.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return saved;
  }
}
