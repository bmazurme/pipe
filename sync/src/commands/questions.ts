import { BridgeClient, type QuestionCardSummary } from '../bridgeClient.js';
import { loadConfig } from '../config.js';
import { log } from '../log.js';

export interface QuestionsOptions {
  all?: boolean;
  json?: boolean;
}

type QuestionsClient = Pick<BridgeClient, 'listQuestions'>;

const TEXT_MAX = 160;

function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
  return line.length > TEXT_MAX ? `${line.slice(0, TEXT_MAX - 1)}…` : line;
}

export function formatQuestions(cards: QuestionCardSummary[]): string {
  return cards
    .map((card) => {
      const lines = [`${card.taskKey}  (${card.openCount} open${card.archived ? ', archived' : ''})`];
      for (const q of card.questions.filter((x) => !x.resolved)) {
        lines.push(`  #${q.id} [job #${q.jobId ?? '-'}] ${firstLine(q.text)}`);
      }
      return lines.join('\n');
    })
    .join('\n\n');
}

// Lists the open questions worker runs asked, so a blocked run is visible without the Questions page.
export async function questionsCommand(
  options: QuestionsOptions,
  deps: { client?: QuestionsClient } = {},
): Promise<void> {
  const client = deps.client ?? new BridgeClient(loadConfig().bridge.apiUrl);
  let cards = await client.listQuestions(false);
  if (options.all) cards = [...cards, ...(await client.listQuestions(true))];

  if (options.json) {
    log.info(JSON.stringify(cards, null, 2));
    return;
  }

  if (cards.length === 0) {
    log.info('No open questions.');
    return;
  }

  log.info(formatQuestions(cards));
}
