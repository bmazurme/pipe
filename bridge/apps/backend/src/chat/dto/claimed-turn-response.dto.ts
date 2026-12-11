import { ClaimedCodexDto } from '../../worker/dto/codex-credential.dto';
import { ClaimedProviderDto } from '../../worker/dto/provider-credential-response.dto';
import { ChatModel } from '../entities/chat.entity';
import { ChatMessageRole } from '../entities/chat-message.entity';

export interface ClaimedTurnAttachment {
  id: number;
  name: string;
  size: number;
  isImage: boolean;
}

export interface ClaimedTurnHistoryEntry {
  role: ChatMessageRole;
  content: string;
  // Files attached to this message, which the worker downloads (one request each) and
  // puts where Claude can read them. Absent when there are none.
  attachments?: ClaimedTurnAttachment[];
}

export class ClaimedTurnResponseDto {
  messageId: number;
  chatId: number;
  model: ChatModel;
  // The stored API key for a gpt/deepseek/qwen turn (the account's first one for that provider); null when there is
  // none — the worker then falls back to its own environment.
  provider: ClaimedProviderDto | null;
  // The account's first stored Claude token for a sonnet/opus turn; null when there is none (the worker then uses its own login).
  claudeToken: string | null;
  // A Codex turn's leased ChatGPT sign-in; handed back when the turn ends.
  codex: ClaimedCodexDto | null;
  // A worker capability this chat is pinned to (today only 'fusion'): the worker runs the turn with that capability's MCP tools, not
  // the usual toolless/bridge-tool chat path. Null for an ordinary conversation.
  requiredCapability: string | null;
  // Text of the Context snapshotted into the chat at creation; null when none was attached.
  context: string | null;
  // Every message in the chat up to and including the user message this
  // pending reply answers — worker is stateless between turns, so it needs
  // full context each time, not just the latest message.
  history: ClaimedTurnHistoryEntry[];
  // True for an internal question (the router's classifier) that the worker must run with no tools at all.
  toolless: boolean;
}
