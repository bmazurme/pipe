import { Injectable, Logger } from '@nestjs/common';

import { DeploymentAccessService } from '../auth/deployment-access';
import { ChatOneShotService } from '../chat/chat-oneshot.service';
import { ChatModel } from '../chat/entities/chat.entity';
import {
  type Scenario,
  type ScenarioInput,
  buildScenarioPrompt,
  parseScenarios,
} from './forecast-llm';
import { MODEL_CHOICES } from './vector-defaults';
import { PURPOSE } from './vector-profile-llm.service';

export interface ScenarioResult {
  scenarios: Map<string, Scenario>;
  /** The model that answered; null when none did. */
  model: string | null;
  status: string;
}

// Asks a model from the pool for the scenarios of the candidate directions: the models in `models`, in order, each through a toolless chat any worker able to
// run it claims; the next one is asked when one does not answer, answers badly or has no worker. When none does, the caller shows the rules' own template —
// the forecast is never held back by a model.
@Injectable()
export class VectorForecastLlmService {
  private readonly logger = new Logger(VectorForecastLlmService.name);

  constructor(
    private readonly oneShot: ChatOneShotService,
    private readonly access: DeploymentAccessService,
  ) {}

  async scenarios(
    models: string[],
    input: ScenarioInput,
    timeoutMs = 180_000,
  ): Promise<ScenarioResult> {
    const none = (status: string): ScenarioResult => ({
      scenarios: new Map(),
      model: null,
      status,
    });
    const chain = models.filter((model) => MODEL_CHOICES.includes(model));

    if (chain.length === 0) return none('не задано ни одной модели');

    const userId = await this.access.ownerId();

    if (userId === null) return none('нет владельца для чата с моделью');

    const prompt = buildScenarioPrompt(input);
    const failures: string[] = [];

    for (const model of chain) {
      const answer = await this.oneShot.ask({
        userId,
        model: model as ChatModel,
        purpose: PURPOSE,
        title: 'Vector: сценарии направлений',
        prompt,
        timeoutMs,
      });

      if (answer === null) {
        failures.push(`${model} — не ответила`);
        continue;
      }

      const scenarios = parseScenarios(answer, input);

      if (scenarios.size > 0) {
        return {
          scenarios,
          model,
          status: `сценарии написала ${model}${failures.length > 0 ? ` (до неё: ${failures.join('; ')})` : ''}`,
        };
      }

      failures.push(`${model} — ответ не разобран`);
    }

    this.logger.warn(
      `Vector forecast: no model answered (${failures.join('; ')})`,
    );

    return none(
      `модели не справились (${failures.join('; ')}) — сценарии по шаблону`,
    );
  }
}
