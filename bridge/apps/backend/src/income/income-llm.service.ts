import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { DeploymentAccessService } from '../auth/deployment-access';
import { ChatOneShotService } from '../chat/chat-oneshot.service';
import { ChatModel } from '../chat/entities/chat.entity';
import { IncomeLlmUsage } from './entities/income-llm-usage.entity';
import { NotAnonymizedError } from './income-anonymize';
import { MODEL_CHOICES } from './income-defaults';
import { IncomeService } from './income.service';
import { localTime } from './local-time';

export const PURPOSE = 'income';

export type AskOutcome<T> =
  | { ok: true; value: T; model: string; status: string }
  | {
      ok: false;
      reason: 'budget' | 'anonymize' | 'models' | 'owner';
      status: string;
    };

export interface BudgetView {
  week: string;
  used: number;
  limit: number;
}

// The ONLY way the Income module talks to a model. Three things happen here and nowhere else:
//  1. the whole prompt goes through the module's dictionary (`toLlm`) — a text in which a dictionary word survived is not sent at all;
//  2. the weekly budget (income_settings.weeklyLlmLimit) is checked before every attempt and each attempt is counted;
//  3. the pool: the models of the settings in order, each through a toolless one-shot chat any able worker claims; the next one when a model does not
//     answer or its answer cannot be used (`accept` returns null). The answer is given back with the real words restored.
@Injectable()
export class IncomeLlmService {
  private readonly logger = new Logger(IncomeLlmService.name);

  constructor(
    private readonly oneShot: ChatOneShotService,
    private readonly access: DeploymentAccessService,
    private readonly income: IncomeService,
    @InjectRepository(IncomeLlmUsage)
    private readonly usage: Repository<IncomeLlmUsage>,
  ) {}

  async budget(now = new Date()): Promise<BudgetView> {
    const settings = await this.income.settings();
    const { week } = localTime(now, settings.timezone);
    const row = await this.usage.findOne({ where: { week } });

    return { week, used: row?.calls ?? 0, limit: settings.weeklyLlmLimit };
  }

  async ask<T>(
    title: string,
    rawPrompt: string,
    accept: (answer: string) => T | null,
    timeoutMs?: number,
  ): Promise<AskOutcome<T>> {
    const settings = await this.income.settings();
    const anonymizer = await this.income.anonymizer();
    let prompt: string;

    try {
      prompt = anonymizer.toLlm(rawPrompt);
    } catch (error) {
      if (error instanceof NotAnonymizedError) {
        return { ok: false, reason: 'anonymize', status: error.message };
      }

      throw error;
    }

    const userId = await this.access.ownerId();

    if (userId === null)
      return {
        ok: false,
        reason: 'owner',
        status: 'нет владельца для чата с моделью',
      };

    const chain = settings.models.filter((model) =>
      MODEL_CHOICES.includes(model),
    );

    if (chain.length === 0)
      return {
        ok: false,
        reason: 'models',
        status: 'в настройках не задано ни одной модели',
      };

    const failures: string[] = [];

    for (const model of chain) {
      if (!(await this.take(settings.timezone, settings.weeklyLlmLimit))) {
        return {
          ok: false,
          reason: 'budget',
          status: `недельный лимит запросов (${settings.weeklyLlmLimit}) исчерпан${failures.length ? `; до этого: ${failures.join('; ')}` : ''}`,
        };
      }

      const answer = await this.oneShot.ask({
        userId,
        model: model as ChatModel,
        purpose: PURPOSE,
        title,
        prompt,
        timeoutMs,
      });

      if (answer === null) {
        failures.push(`${model} — не ответила`);
        continue;
      }

      const value = accept(anonymizer.fromLlm(answer));

      if (value === null) {
        failures.push(`${model} — ответ не разобран`);
        continue;
      }

      return {
        ok: true,
        value,
        model,
        status: `ответила ${model}${failures.length ? ` (до неё: ${failures.join('; ')})` : ''}`,
      };
    }

    this.logger.warn(
      `Income: no model answered «${title}» (${failures.join('; ')})`,
    );

    return {
      ok: false,
      reason: 'models',
      status: `модели не справились: ${failures.join('; ')}`,
    };
  }

  // Counts one attempt if the week still has room. The increment is one statement, so two runs at once cannot both take the last one unnoticed.
  private async take(timeZone: string, limit: number): Promise<boolean> {
    if (limit <= 0) return false;

    const { week } = localTime(new Date(), timeZone);
    const rows: Array<{ calls: number }> = await this.usage.query(
      `INSERT INTO "income_llm_usage" ("week", "calls") VALUES ($1, 1)
       ON CONFLICT ("week") DO UPDATE SET "calls" = "income_llm_usage"."calls" + 1
       WHERE "income_llm_usage"."calls" < $2
       RETURNING "calls"`,
      [week, limit],
    );

    return rows.length > 0;
  }
}
