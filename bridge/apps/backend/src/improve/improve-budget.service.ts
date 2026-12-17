import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { LoopControlService } from '../loop/loop-control.service';
import { NotifyService } from '../telegram/notify.service';
import { Job } from '../worker/entities/job.entity';
import {
  decideBudget,
  pauseMessage,
  resumeMessage,
  warnMessage,
  WEEK_MS,
} from './budget';
import { ImproveSettings } from './entities/improve-settings.entity';

const EVERY_MS = 30 * 60_000;

// The brake on a runaway bill: for an owner who set a weekly budget (Improve → Расписания), warns at 80 % of it, and at 100 % puts the automation on
// pause (the same switch as /pause: nothing new starts by itself; what the owner does by hand, and merging, still works). The pause lifts by itself when
// the spend of the last 7 days falls below the budget again, or the budget is raised or switched off. A pause someone else set is never touched.
@Injectable()
export class ImproveBudgetService {
  private readonly logger = new Logger(ImproveBudgetService.name);
  private running = false;

  constructor(
    @InjectRepository(ImproveSettings)
    private readonly settings: Repository<ImproveSettings>,
    @InjectRepository(Job)
    private readonly jobs: Repository<Job>,
    private readonly notifier: NotifyService,
    @Optional() private readonly control?: LoopControlService,
  ) {}

  // What the Improve jobs of the last 7 days cost (the CLI's figure; a job that reported none counts for nothing, so this is a floor).
  async weekSpend(userId: number, now = new Date()): Promise<number> {
    const row = await this.jobs
      .createQueryBuilder('job')
      .select("COALESCE(SUM((job.usage->>'costUsd')::numeric), 0)", 'sum')
      .where('job.userId = :userId', { userId })
      .andWhere("job.taskKey LIKE 'improve:%'")
      .andWhere('job.createdAt >= :since', {
        since: new Date(now.getTime() - WEEK_MS),
      })
      .getRawOne<{ sum: string }>();

    return Number(row?.sum ?? 0);
  }

  @Interval(EVERY_MS)
  @LeaderOnly()
  async sweep(now = new Date()): Promise<number> {
    if (this.running || !this.control) return 0;

    this.running = true;

    try {
      const owners = await this.settings.find({
        where: { weeklyBudgetUsd: MoreThan(0) },
      });
      let acted = 0;

      for (const row of owners) {
        acted += await this.check(row, now);
      }

      // Nobody has a budget any more, yet the automation is still held by one: let it go.
      if (owners.length === 0) {
        const state = await this.control.state();

        if (state.paused && state.pausedBy === 'budget') {
          await this.control.resume();
          await this.notifier.send(resumeMessage('off', 0, 0));
          acted += 1;
        }
      }

      return acted;
    } catch (error) {
      this.logger.warn(
        `Budget check failed: ${error instanceof Error ? error.message : String(error)}`,
      );

      return 0;
    } finally {
      this.running = false;
    }
  }

  private async check(row: ImproveSettings, now: Date): Promise<number> {
    const control = this.control as LoopControlService;
    const spent = await this.weekSpend(row.userId, now);
    const decision = decideBudget({
      budgetUsd: row.weeklyBudgetUsd,
      spentUsd: spent,
      now,
      warnedAt: row.budgetWarnedAt,
      pausedAt: row.budgetPausedAt,
      loop: await control.state(),
    });

    switch (decision.action) {
      case 'warn':
        // Marked first: a failing send is not retried every half hour.
        await this.settings.update(
          { userId: row.userId },
          { budgetWarnedAt: now },
        );
        await this.notifier.send(warnMessage(spent, row.weeklyBudgetUsd));

        return 1;
      case 'pause':
        await control.pause(
          `недельный бюджет Improve исчерпан: $${spent.toFixed(2)} из $${row.weeklyBudgetUsd}`,
          'budget',
        );
        await this.settings.update(
          { userId: row.userId },
          { budgetPausedAt: now, budgetWarnedAt: now },
        );
        await this.notifier.send(pauseMessage(spent, row.weeklyBudgetUsd), {
          urgent: true,
        });

        return 1;
      case 'resume':
        await control.resume();
        await this.settings.update(
          { userId: row.userId },
          { budgetPausedAt: null },
        );
        await this.notifier.send(
          resumeMessage(decision.why, spent, row.weeklyBudgetUsd),
        );

        return 1;
      default:
        return 0;
    }
  }
}
