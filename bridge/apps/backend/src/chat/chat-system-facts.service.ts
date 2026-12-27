import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, MoreThan, Repository } from 'typeorm';

import { DeploymentAccessService } from '../auth/deployment-access';
import { AppLogService } from '../logs/app-log.service';
import { Job, JobStatus } from '../worker/entities/job.entity';
import { Worker } from '../worker/entities/worker.entity';
import { isWorkerOnline } from '../worker/worker-online';
import {
  detectIntent,
  type FactsIntent,
  groupAlerts,
  renderBroken,
  renderExplain,
  type RunDetail,
  type SystemSnapshot,
} from './system-facts';
import { SystemFactsSources } from './system-facts-sources';

const DAY_MS = 24 * 60 * 60_000;
const LOG_TAIL_CHARS = 6_000;

export interface RecentRun {
  source: 'improve-run' | 'worker-job';
  id: number;
  status: string;
  model: string;
  title: string;
  at: Date;
}

// A11 — reads the system for the chat. Only the account's owner gets any of it (it is the owner's whole deployment, not one user's data), and nothing
// here writes. Two ways in: a question that is plainly about the system gets the snapshot put in front of the model (works for every model, Claude
// included, with no tool loop), and the same facts are offered as read tools to the models that can call them (ChatToolsController).
@Injectable()
export class ChatSystemFactsService {
  private readonly logger = new Logger(ChatSystemFactsService.name);

  constructor(
    @InjectRepository(Job)
    private readonly jobs: Repository<Job>,
    @InjectRepository(Worker)
    private readonly workers: Repository<Worker>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly appLogs: AppLogService,
    private readonly access: DeploymentAccessService,
    // Improve runs and the boards' drift come from the satellites through this registry (decision D2: chat is core and imports no satellite).
    private readonly sources: SystemFactsSources,
  ) {}

  isOwner(userId: number): Promise<boolean> {
    return this.access.isOwner(userId);
  }

  // The text to put in front of the model for this message, or null when the message is not about the system (or the person is not the owner).
  async forMessage(userId: number, text: string): Promise<string | null> {
    const intent = detectIntent(text);

    if (!intent) return this.forTopic(userId, text);
    if (!(await this.isOwner(userId))) return null;

    try {
      return await this.render(userId, intent);
    } catch (error) {
      // A snapshot that could not be taken must not fail the turn: the model answers without it.
      this.logger.warn(
        `System facts for a chat turn failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return null;
    }
  }

  // A message about a topic a satellite registered (Income): its facts, for the owner only. A topic that fails costs only itself.
  private async forTopic(userId: number, text: string): Promise<string | null> {
    const topic = this.sources.topics.find((source) => source.matches(text));

    if (!topic || !(await this.isOwner(userId))) return null;

    try {
      return await topic.render(userId, new Date());
    } catch (error) {
      this.logger.warn(
        `Topic facts «${topic.name}» for a chat turn failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return null;
    }
  }

  render(userId: number, intent: FactsIntent): Promise<string> {
    return intent.kind === 'broken'
      ? this.snapshot(userId).then(renderBroken)
      : this.explain(userId, intent.id).then((detail) =>
          renderExplain(intent.id, detail),
        );
  }

  async snapshot(userId: number, now = new Date()): Promise<SystemSnapshot> {
    const since = new Date(now.getTime() - DAY_MS);
    const { improve, drift: driftSource } = this.sources;
    const [
      health,
      logRows,
      failedRuns,
      failedJobs,
      awaitingAnswers,
      workers,
      drift,
    ] = await Promise.all([
      this.health(),
      this.appLogs.list({ levels: ['warn', 'error'], days: 1, limit: 200 }),
      improve ? improve.failedRuns(userId, since, 10) : [],
      this.jobs.find({
        where: {
          userId,
          status: JobStatus.Failed,
          finishedAt: MoreThan(since),
        },
        order: { finishedAt: 'DESC' },
        take: 10,
        select: ['id', 'model', 'errorMessage', 'finishedAt', 'taskKey'],
      }),
      improve ? improve.awaitingAnswers(userId) : 0,
      this.workers.find({ where: { userId } }),
      driftSource ? driftSource.view(userId, now).catch(() => null) : null,
    ]);
    // A source that is not in this process is said, not taken for «nothing is failing».
    const unavailable = [
      ...(improve ? [] : ['Improve runs and their questions']),
      ...(driftSource ? [] : ['boards drift']),
    ];

    return {
      now,
      health,
      alerts: groupAlerts(logRows),
      failedRuns,
      failedJobs: failedJobs.map((job) => ({
        id: job.id,
        model: job.model,
        error: job.errorMessage,
        finishedAt: job.finishedAt,
        taskKey: job.taskKey,
      })),
      awaitingAnswers,
      drift,
      unavailable,
      workers: {
        online: workers
          .filter(
            (w) => w.enabled && isWorkerOnline(w.lastSeenAt, now.getTime()),
          )
          .map((w) => w.name),
        offline: workers
          .filter(
            (w) => w.enabled && !isWorkerOnline(w.lastSeenAt, now.getTime()),
          )
          .map((w) => w.name),
      },
    };
  }

  // The same number can be an Improve run and a Worker job: both are shown, each under its own heading.
  async explain(userId: number, id: number): Promise<RunDetail> {
    const improve = this.sources.improve;
    const run = improve ? await improve.run(userId, id) : null;
    const jobId = run?.jobId ?? null;
    const [own, linked] = await Promise.all([
      this.jobs.findOne({ where: { id, userId } }),
      jobId !== null && jobId !== id
        ? this.jobs.findOne({ where: { id: jobId, userId } })
        : null,
    ]);
    const job = own ?? linked;

    return {
      run,
      job: job && {
        id: job.id,
        status: job.status,
        model: job.model,
        error: job.errorMessage,
        logs: (job.logs ?? '').slice(-LOG_TAIL_CHARS),
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        costUsd: job.usage?.costUsd ?? null,
      },
      linkedJobId: jobId,
    };
  }

  // Newest first across both kinds, for «what ran lately».
  async recent(
    userId: number,
    limit: number,
    status?: string,
  ): Promise<RecentRun[]> {
    const take = Math.min(Math.max(limit, 1), 30);
    const improve = this.sources.improve;
    const [runs, jobs] = await Promise.all([
      improve ? improve.recent(userId, take, status) : [],
      this.jobs.find({
        where: { userId, ...(status ? { status: status as JobStatus } : {}) },
        order: { id: 'DESC' },
        take,
        select: ['id', 'model', 'status', 'createdAt', 'taskKey'],
      }),
    ]);

    return [
      ...runs.map((run): RecentRun => ({ source: 'improve-run', ...run })),
      ...jobs.map((job): RecentRun => ({
        source: 'worker-job',
        id: job.id,
        status: job.status,
        model: job.model,
        title: job.taskKey ?? '',
        at: job.createdAt,
      })),
    ]
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, take);
  }

  private async health(): Promise<{
    database: boolean;
    pendingMigrations: boolean;
  }> {
    try {
      await this.dataSource.query('SELECT 1');

      return {
        database: true,
        pendingMigrations: await this.dataSource.showMigrations(),
      };
    } catch {
      return { database: false, pendingMigrations: true };
    }
  }
}

// Used by the claim handler to know the last thing the person said.
export function lastUserMessage(
  history: Array<{ role: string; content: string }>,
): string {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'user') return history[i].content;
  }

  return '';
}
