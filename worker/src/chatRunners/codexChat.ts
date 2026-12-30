import { mkdirSync, rmSync } from 'node:fs';

import type { ChatHistoryEntry } from '../chatBridgeClient.js';
import { buildExitFailureMessage } from '../failureMessage.js';
import { logger } from '../logger.js';
import { makeRunDir } from '../modelRunners/claudeRunner.js';
import { runCodex, type CodexHandBack, type CodexLease } from '../modelRunners/codexRunner.js';
import { buildPrompt } from './claudeChat.js';

// A chat turn on Codex (OpenAI's CLI, the owner's ChatGPT plan). Like `claude -p`, `codex exec` is one stateless turn, so the whole conversation is
// restated each time. It only reads (a read-only sandbox in an empty directory): a chat answers, it does not run things. Attachments are not passed
// on yet — the model is told a file could not be loaded rather than guessing at it.
export async function codexChat(
  history: ChatHistoryEntry[],
  lease: CodexLease,
  workDir: string,
  release: (handBack: CodexHandBack) => Promise<void>,
  options: {
    proxyUrl?: string;
    context?: string | null;
    onProgress?: (text: string) => void | Promise<void>;
    timeoutMs?: number;
    signal?: AbortSignal;
    toolless?: boolean;
  } = {},
): Promise<{ text: string; reasoning: string | null }> {
  mkdirSync(workDir, { recursive: true });
  const turnDir = makeRunDir(workDir, 'chat-');

  try {
    const prompt = buildPrompt(history, new Set(), options.context, !options.toolless);
    const result = await runCodex({
      cwd: turnDir,
      prompt,
      lease,
      scratchDir: workDir,
      sandbox: 'read-only',
      onOutput: () => {},
      onText: (text) => {
        // `async` so a synchronous throw from onProgress becomes a rejection too — progress must never break the turn.
        void (async () => options.onProgress?.(text))().catch(() => undefined);
      },
      proxyUrl: options.proxyUrl,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      release,
    });

    if (result.exitCode !== 0) {
      throw new Error(result.failure ?? buildExitFailureMessage(result.exitCode, result.output));
    }

    return { text: result.output.trim(), reasoning: null };
  } finally {
    try {
      rmSync(turnDir, { recursive: true, force: true });
    } catch (err) {
      logger.warn({ err, turnDir }, 'could not remove chat turn dir');
    }
  }
}
