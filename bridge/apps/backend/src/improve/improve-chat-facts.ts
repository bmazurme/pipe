import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';

import {
  type FactsRecentRun,
  type FactsRun,
  type ImproveFactsSource,
  SystemFactsSources,
} from '../chat/system-facts-sources';
import type { FailedRun } from '../chat/system-facts';
import { ImproveRun, ImproveRunStatus } from './entities/improve-run.entity';

// Improve's part of the chat's system facts (A11): failed and waiting runs, one run in detail, the latest runs. Registered with the core's
// registry at start-up (CORE-SPLIT decision D2) — chat lives in the core and reads no Improve table itself.
@Injectable()
export class ImproveChatFacts implements ImproveFactsSource, OnModuleInit {
  constructor(
    @InjectRepository(ImproveRun)
    private readonly runs: Repository<ImproveRun>,
    private readonly sources: SystemFactsSources,
  ) {}

  onModuleInit(): void {
    this.sources.registerImprove(this);
  }

  async failedRuns(
    userId: number,
    since: Date,
    take: number,
  ): Promise<FailedRun[]> {
    const runs = await this.runs.find({
      where: {
        userId,
        status: ImproveRunStatus.Failed,
        finishedAt: MoreThan(since),
      },
      order: { finishedAt: 'DESC' },
      take,
    });

    return runs.map((run) => ({
      id: run.id,
      kind: run.kind,
      issueNumber: run.issueNumber,
      title: run.issueTitle,
      model: run.model,
      error: run.error,
      finishedAt: run.finishedAt,
      prNumber: run.prNumber,
    }));
  }

  awaitingAnswers(userId: number): Promise<number> {
    return this.runs.count({
      where: { userId, status: ImproveRunStatus.AwaitingAnswer },
    });
  }

  async run(userId: number, id: number): Promise<FactsRun | null> {
    const run = await this.runs.findOne({ where: { id, userId } });

    return (
      run && {
        id: run.id,
        kind: run.kind,
        status: run.status,
        trigger: run.trigger,
        model: run.model,
        issueNumber: run.issueNumber,
        title: run.issueTitle,
        prNumber: run.prNumber,
        prUrl: run.prUrl,
        branch: run.branch,
        note: run.note,
        error: run.error,
        gateRetries: run.gateRetries ?? 0,
        escalatedFromRunId: run.escalatedFromRunId ?? null,
        createdAt: run.createdAt,
        finishedAt: run.finishedAt,
        jobId: run.jobId,
      }
    );
  }

  async recent(
    userId: number,
    take: number,
    status?: string,
  ): Promise<FactsRecentRun[]> {
    const runs = await this.runs.find({
      where: {
        userId,
        ...(status ? { status: status as ImproveRunStatus } : {}),
      },
      order: { id: 'DESC' },
      take,
    });

    return runs.map((run) => ({
      id: run.id,
      status: run.status,
      model: run.model,
      title: run.issueNumber
        ? `issue #${run.issueNumber} ${run.issueTitle}`
        : run.issueTitle,
      at: run.createdAt,
    }));
  }
}
