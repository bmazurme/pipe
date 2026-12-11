import { ChatBridgeClient, ClaimedChatTurn } from './chatBridgeClient.js';
import { clipReasoning, clipReply } from './chatReply.js';
import { claudeChat } from './chatRunners/claudeChat.js';
import { fusionChat } from './chatRunners/fusionChat.js';
import { codexChat } from './chatRunners/codexChat.js';
import { openAiCompatibleChat } from './chatRunners/openAiCompatibleChat.js';
import { toolsetForTurn } from './chatTools.js';
import { resolveChatProvider } from './chatProviders.js';
import { CancelledError } from './cancelled.js';
import { CHAT_TURN_TIMEOUT_SEC, type WorkerConfig } from './config.js';
import { chatLogger } from './logger.js';
import type { ClaudeReport } from './modelRunners/claudeUsage.js';
import { ClaudeRunError } from './modelRunners/claudeRunner.js';
import { CodexRunError } from './modelRunners/codexRunner.js';

// Chat has no parcel and no result to upload — one model call per turn, then
// report the reply (or the failure) straight back. Sonnet/Opus spawn the
// same claude CLI Worker jobs use (a scratch work dir only because the CLI
// requires a cwd, removed right after); gpt/deepseek/qwen share the exact
// OpenAI-compatible provider config jobs use, nothing about execution.
export const CHAT_SHUTDOWN_FAILURE_MESSAGE = 'Worker был остановлен';

export function chatTimeoutMessage(timeoutSec: number): string {
  return `Модель не ответила за ${Math.max(1, Math.ceil(timeoutSec / 60))} мин`;
}

export async function processChatTurn(
  client: ChatBridgeClient,
  turn: ClaimedChatTurn,
  config: WorkerConfig,
  options: { shutdown?: AbortSignal } = {},
): Promise<void> {
  const chatTimeoutSec = config.chatTimeoutSec ?? CHAT_TURN_TIMEOUT_SEC;
  const clog = chatLogger(turn.messageId);

  const reports: Promise<void>[] = [];
  // A Codex turn's sign-in goes back exactly once: from the run, or — when the turn failed before it started — at the end.
  let codexReleased = !turn.codex;
  const releaseCodex = async (handBack: { authJson: string | null; failure: string | null }): Promise<void> => {
    if (codexReleased || !turn.codex) return;
    codexReleased = true;
    await client.releaseCodex(turn.codex, handBack);
  };

  try {
    const provider = resolveChatProvider(turn.model, process.env, turn.provider);

    if (provider.tool === 'codex' && !turn.codex) {
      throw new Error('Нет входа Codex для этого хода: загрузите auth.json на странице Worker');
    }

    // Driven from Fusion 360's own MCP tools, not whatever the model's own provider normally offers — bridge only ever pins this
    // to a Claude model (chat.service.ts's createChat), checked again here since a stale/misconfigured worker should fail clearly,
    // not silently fall back to a tool-less conversation.
    if (turn.requiredCapability === 'fusion' && provider.tool !== 'claude') {
      throw new Error('Fusion 360 работает только с моделью Claude (Sonnet, Opus или Haiku) — ей нужна оболочка');
    }

    const { text, reasoning } = turn.requiredCapability === 'fusion' && provider.tool === 'claude'
      ? await fusionChat(turn.history, provider.claudeModel, config.workDir, config.proxyUrl, (report) => {
          reports.push(client.reportClaudeUsage(report));
        }, turn.claudeToken, (text) => client.reportProgress(turn.messageId, text), turn.context, chatTimeoutSec * 1000, options.shutdown)
      : provider.tool === 'codex'
      ? await codexChat(turn.history, turn.codex!, config.workDir, releaseCodex, {
          proxyUrl: config.proxyUrl,
          context: turn.context,
          onProgress: (text) => client.reportProgress(turn.messageId, text),
          timeoutMs: chatTimeoutSec * 1000,
          signal: options.shutdown,
          toolless: turn.toolless,
        })
      : provider.tool === 'claude'
      ? await claudeChat(turn.history, provider.claudeModel, config.workDir, config.proxyUrl, (attachmentId) => client.downloadAttachment(turn.messageId, attachmentId), (report) => {
          reports.push(client.reportClaudeUsage(report));
        }, turn.claudeToken, (text) => client.reportProgress(turn.messageId, text), turn.context, chatTimeoutSec * 1000, options.shutdown, turn.toolless)
      : { text: await openAiCompatibleChat(turn.history, provider, config.proxyUrl, await toolsetForTurn(config, (message) => clog.warn({}, message)), turn.context, (text) => client.reportProgress(turn.messageId, text)), reasoning: null };

    await Promise.all(reports);
    await client.complete(turn.messageId, clipReply(text), reasoning ? clipReasoning(reasoning) : null);
    clog.info('succeeded');
  } catch (error) {
    // A turn that was stopped or timed out still cost tokens.
    const failedReport = (error as { report?: ClaudeReport } | null)?.report;
    if (failedReport) {
      try {
        await client.reportClaudeUsage(failedReport);
      } catch (usageError) {
        clog.warn({ err: usageError }, 'could not report usage of a turn that did not finish');
      }
    }

    const message =
      error instanceof CancelledError
        ? CHAT_SHUTDOWN_FAILURE_MESSAGE
        : error instanceof ClaudeRunError || (error instanceof CodexRunError && /timed out/.test(error.message))
          ? chatTimeoutMessage(chatTimeoutSec)
          : error instanceof Error
            ? error.message
            : String(error);
    clog.error({ err: error }, 'failed');

    try {
      await client.fail(turn.messageId, message);
    } catch (failError) {
      clog.error({ err: failError }, 'additionally failed to report failure status');
    }
  } finally {
    await releaseCodex({ authJson: null, failure: null });
  }
}
