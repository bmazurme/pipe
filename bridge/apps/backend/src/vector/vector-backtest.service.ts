import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { TelegramCommandRegistry } from '../loop/telegram-callbacks';
import { TelegramService } from '../telegram/telegram.service';
import {
  type BacktestReport,
  type ItemView,
  type RunLine,
  type RunView,
  backtestOf,
  pickBaseline,
  quarterKey,
} from './backtest';
import { backtestText } from './backtest-text';
import { VectorForecast } from './entities/vector-forecast.entity';
import { VectorSkill } from './entities/vector-skill.entity';
import { VectorSprintItem } from './entities/vector-sprint-item.entity';
import { VectorSprint } from './entities/vector-sprint.entity';
import { VectorService } from './vector.service';
import { localParts } from './week';

const CHECK_EVERY_MS = 6 * 60 * 60_000;

function linesOf(rows: VectorForecast[]): RunLine[] {
  return rows.map((row) => {
    let gaps: RunLine['gaps'] = [];

    try {
      const payload = JSON.parse(row.scenario ?? '{}') as {
        gaps?: RunLine['gaps'];
      };

      gaps = Array.isArray(payload.gaps) ? payload.gaps : [];
    } catch {
      // A row whose text cannot be read counts as one without gaps.
    }

    return {
      horizon: row.horizon,
      rank: row.rank,
      directionId: row.directionId,
      fit: row.fit,
      score: row.score,
      probability: row.probability,
      gaps,
    };
  });
}

// The quarterly check of the forecasts against what happened (VECTOR-PLAN.md, stage 6): the run of about 90 days ago next to the latest one, the gaps it named,
// the sprints in between. Goes to the owner's Telegram once per calendar quarter (the marker is in the settings, so a restart or a new leader does not repeat
// it); /vector_backtest shows it any time, and the page shows the same report.
@Injectable()
export class VectorBacktestService implements OnModuleInit {
  private readonly logger = new Logger(VectorBacktestService.name);

  constructor(
    private readonly vector: VectorService,
    @InjectRepository(VectorForecast)
    private readonly forecasts: Repository<VectorForecast>,
    @InjectRepository(VectorSkill)
    private readonly skills: Repository<VectorSkill>,
    @InjectRepository(VectorSprint)
    private readonly sprints: Repository<VectorSprint>,
    @InjectRepository(VectorSprintItem)
    private readonly items: Repository<VectorSprintItem>,
    private readonly telegram: TelegramService,
    @Optional() private readonly commands?: TelegramCommandRegistry,
  ) {}

  onModuleInit(): void {
    this.commands?.register('/vector_backtest', async () =>
      backtestText(await this.report()),
    );
  }

  async report(): Promise<BacktestReport> {
    const dates = (
      await this.forecasts
        .createQueryBuilder('f')
        .select('f.runAt', 'runAt')
        .distinct(true)
        .orderBy('f.runAt', 'DESC')
        .getRawMany<{ runAt: Date }>()
    ).map((row) => new Date(row.runAt));
    const baseline = pickBaseline(dates);
    const wanted = baseline ? [baseline.then, baseline.now] : [];
    const rows =
      wanted.length > 0
        ? await this.forecasts.find({ where: { runAt: In(wanted) } })
        : [];
    const runs: RunView[] = dates.map((runAt) => ({
      runAt,
      lines: linesOf(
        rows.filter((row) => row.runAt.getTime() === runAt.getTime()),
      ),
    }));
    const skills = await this.skills.find();
    const sprints = await this.sprints.find();
    const at = new Map(sprints.map((sprint) => [sprint.id, sprint.createdAt]));
    const items: ItemView[] = (await this.items.find()).flatMap((item) => {
      const sprintAt = at.get(item.sprintId);

      return sprintAt
        ? [{ skillId: item.skillId, sprintAt, doneAt: item.doneAt }]
        : [];
    });

    return backtestOf({
      runs,
      skills: skills.map((skill) => ({
        id: skill.skillId,
        level: skill.level,
        confidence: skill.confidence,
      })),
      items,
    });
  }

  @Interval(CHECK_EVERY_MS)
  @LeaderOnly()
  async tick(now = new Date()): Promise<void> {
    try {
      await this.sendIfDue(now);
    } catch (error) {
      this.logger.warn(
        `Vector backtest failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Sends the report once per quarter, when two forecasts are far enough apart. Returns what happened, for the tests and the log. */
  async sendIfDue(
    now: Date,
  ): Promise<'sent' | 'not-due' | 'not-ready' | 'failed' | 'off'> {
    const settings = await this.vector.settings();

    if (!settings.enabled) return 'off';

    const quarter = quarterKey(localParts(now, settings.timezone).date);

    if (settings.lastBacktestQuarter === quarter) return 'not-due';

    const report = await this.report();

    if (!report.ready) return 'not-ready';

    const chatId = settings.chatId ?? this.telegram.chatId();

    if (!chatId) return 'failed';

    const result = await this.telegram.request('sendMessage', {
      chat_id: chatId,
      text: backtestText(report),
      disable_web_page_preview: true,
    });

    if (!result.ok) {
      this.logger.warn(`Vector backtest not sent: ${result.reason}`);

      return 'failed';
    }

    settings.lastBacktestQuarter = quarter;
    await this.vector.saveSettings(settings);

    return 'sent';
  }
}
