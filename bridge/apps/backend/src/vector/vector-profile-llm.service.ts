import { Injectable, Logger } from '@nestjs/common';

import { DeploymentAccessService } from '../auth/deployment-access';
import { ChatOneShotService } from '../chat/chat-oneshot.service';
import { ChatModel } from '../chat/entities/chat.entity';
import type { Counter } from './profile-counters';
import {
  type Refinement,
  type SkillDigest,
  buildPrompt,
  parseRefinements,
} from './profile-llm';
import { MODEL_CHOICES } from './vector-defaults';

export const PURPOSE = 'vector';

export interface RefineResult {
  refinements: Map<string, Refinement>;
  /** The model that answered; null when none did. */
  model: string | null;
  /** One line for the owner: who refined, or why nobody did. */
  status: string;
}

// Asks a model to refine the counters' levels. Pool: the models in `models`, in order; each question goes through a chat that any worker able to run that
// model claims (a toolless chat, purpose `vector`), the next model is asked when one does not answer in time, answers badly or has no worker. If every one
// fails the caller keeps the counters: the profile is never held back by a model.
@Injectable()
export class VectorProfileLlmService {
  private readonly logger = new Logger(VectorProfileLlmService.name);

  constructor(
    private readonly oneShot: ChatOneShotService,
    private readonly access: DeploymentAccessService,
  ) {}

  async refine(
    models: string[],
    digests: SkillDigest[],
    counters: Counter[],
    timeoutMs = 90_000,
  ): Promise<RefineResult> {
    const none = (status: string): RefineResult => ({
      refinements: new Map(),
      model: null,
      status,
    });

    if (digests.length === 0) return none('нечего уточнять');

    const chain = models.filter((model) => MODEL_CHOICES.includes(model));

    if (chain.length === 0) return none('не задано ни одной модели');

    const userId = await this.access.ownerId();

    if (userId === null) return none('нет владельца для чата с моделью');

    const prompt = buildPrompt(digests);
    const failures: string[] = [];

    for (const model of chain) {
      const answer = await this.oneShot.ask({
        userId,
        model: model as ChatModel,
        purpose: PURPOSE,
        title: 'Vector: уточнение профиля',
        prompt,
        timeoutMs,
      });

      if (answer === null) {
        failures.push(`${model} — не ответила`);
        continue;
      }

      const refinements = parseRefinements(
        answer,
        counters,
        new Map(digests.map((digest) => [digest.skillId, digest.maxStep])),
      );

      if (refinements.size > 0) {
        return {
          refinements,
          model,
          status: `уточнила ${model}: ${refinements.size} из ${counters.length}${failures.length > 0 ? ` (до неё: ${failures.join('; ')})` : ''}`,
        };
      }

      failures.push(`${model} — ответ не разобран`);
    }

    this.logger.warn(
      `Vector profile: no model answered (${failures.join('; ')})`,
    );

    return none(
      `модели не справились (${failures.join('; ')}) — только счётчики`,
    );
  }
}
