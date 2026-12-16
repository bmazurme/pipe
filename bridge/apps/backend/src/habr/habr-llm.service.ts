import { Injectable, Logger } from '@nestjs/common';

import { DeploymentAccessService } from '../auth/deployment-access';
import { ChatOneShotService } from '../chat/chat-oneshot.service';
import { ChatModel } from '../chat/entities/chat.entity';
import { LLM_MODEL_CHOICES } from './habr-defaults';
import {
  type LlmItem,
  type LlmRating,
  type TasteTitles,
  buildPrompt,
  parseRatings,
} from './habr-llm';
import type { HabrTopic } from './habr-defaults';

// The answer must cover at least this share of the asked articles; a model that returned three of thirty is as good as none, the next one is asked.
const MIN_COVERAGE = 0.6;
export const PURPOSE = 'habr';

export interface RateResult {
  ratings: Map<number, LlmRating>;
  /** The model that answered; null when none did. */
  model: string | null;
  /** One line for /habr: who rated how many, or why nobody did. */
  status: string;
}

// Asks a model to rate articles. Pool: the models in `models`, in order; each question goes through a chat that any worker able to run that model claims
// (so a Claude worker, a Pi worker and the VM worker all serve it), and the next model is asked when one does not answer in time, answers badly or has no worker.
// If every one fails the caller keeps the topic score: the digest is never held back by a model.
@Injectable()
export class HabrLlmService {
  private readonly logger = new Logger(HabrLlmService.name);

  constructor(
    private readonly oneShot: ChatOneShotService,
    private readonly access: DeploymentAccessService,
  ) {}

  async rate(
    models: string[],
    topics: HabrTopic[],
    stopWords: string[],
    items: LlmItem[],
    timeoutMs?: number,
    taste?: TasteTitles,
  ): Promise<RateResult> {
    const none = (status: string): RateResult => ({
      ratings: new Map(),
      model: null,
      status,
    });

    if (items.length === 0) return none('нечего оценивать');

    const chain = models.filter((model) => LLM_MODEL_CHOICES.includes(model));

    if (chain.length === 0) return none('не задано ни одной модели');

    const userId = await this.access.ownerId();

    if (userId === null) return none('нет владельца для чата с моделью');

    const prompt = buildPrompt(topics, stopWords, items, taste);
    const ids = items.map((item) => item.id);
    const failures: string[] = [];

    for (const model of chain) {
      const answer = await this.oneShot.ask({
        userId,
        model: model as ChatModel,
        purpose: PURPOSE,
        title: 'Хабр: оценка статей',
        prompt,
        timeoutMs,
      });

      if (answer === null) {
        failures.push(`${model} — не ответила`);
        continue;
      }

      const ratings = parseRatings(answer, ids);

      if (ratings.size >= Math.ceil(ids.length * MIN_COVERAGE)) {
        return {
          ratings,
          model,
          status: `оценила ${model}: ${ratings.size} из ${ids.length}${failures.length > 0 ? ` (до неё: ${failures.join('; ')})` : ''}`,
        };
      }

      failures.push(`${model} — разобрано ${ratings.size} из ${ids.length}`);
    }

    this.logger.warn(`Habr rating: no model answered (${failures.join('; ')})`);

    return none(`модели не справились (${failures.join('; ')}) — по темам`);
  }
}
