import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { formatQuestions, questionsCommand } from './questions.js';
import type { QuestionCardSummary } from '../bridgeClient.js';

const card = (taskKey: string, archived = false): QuestionCardSummary => ({
  taskKey,
  project: '7',
  openCount: archived ? 0 : 1,
  archived,
  questions: [
    { id: 5, text: '\nWhich db?\nmore', resolved: archived, jobId: 12 },
    { id: 6, text: 'done one', resolved: true, jobId: null },
  ],
});

async function capture(run: () => Promise<void>): Promise<string> {
  const original = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => void lines.push(args.join(' '));
  try {
    await run();
  } finally {
    console.log = original;
  }
  return lines.join('\n');
}

describe('formatQuestions', () => {
  it('prints task key, open count and each open question', () => {
    assert.equal(formatQuestions([card('7:1')]), '7:1  (1 open)\n  #5 [job #12] Which db?');
  });
});

describe('questionsCommand', () => {
  it('says so when there are none', async () => {
    const out = await capture(() => questionsCommand({}, { client: { listQuestions: async () => [] } }));
    assert.match(out, /No open questions/);
  });

  it('--all adds archived cards', async () => {
    const out = await capture(() =>
      questionsCommand({ all: true }, { client: { listQuestions: async (a) => [card(a ? '7:2' : '7:1', a)] } }),
    );
    assert.match(out, /7:1/);
    assert.match(out, /7:2 {2}\(0 open, archived\)/);
  });

  it('--json prints valid JSON', async () => {
    const out = await capture(() =>
      questionsCommand({ json: true }, { client: { listQuestions: async () => [card('7:1')] } }),
    );
    assert.equal(JSON.parse(out)[0].taskKey, '7:1');
  });

  it('propagates a bridge error', async () => {
    await assert.rejects(
      questionsCommand(
        {},
        {
          client: {
            listQuestions: async () => {
              throw new Error('Listing questions failed (500): x');
            },
          },
        },
      ),
      /500/,
    );
  });
});
