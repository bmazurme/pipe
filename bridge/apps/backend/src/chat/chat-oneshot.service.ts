import { Injectable, Logger } from '@nestjs/common';

import { ChatService } from './chat.service';
import type { ChatModel } from './entities/chat.entity';
import {
  ChatMessageRole,
  ChatMessageStatus,
} from './entities/chat-message.entity';

export interface AskOptions {
  userId: number;
  model: ChatModel;
  /** What the chat is for (`habr`): marks it toolless for the worker and keeps it out of conversations. */
  purpose: string;
  title: string;
  prompt: string;
  timeoutMs?: number;
  pollMs?: number;
}

export const ASK_TIMEOUT_MS = 120_000;
const POLL_MS = 1_000;

// One question to one model, answered by whichever worker can: bridge has no key for any model API (only the workers do), so the question goes the way a chat
// turn does — a chat of its own, claimed by a worker, answered, read, and deleted again. The same way the router asks Haiku how big a task is
// (RouterClassifierService), for questions that are not about a task. null = no answer in time, a failed turn, or an error: the caller picks another model or
// goes on without one.
@Injectable()
export class ChatOneShotService {
  private readonly logger = new Logger(ChatOneShotService.name);

  constructor(private readonly chats: ChatService) {}

  async ask(options: AskOptions): Promise<string | null> {
    const { userId } = options;
    const timeoutMs = options.timeoutMs ?? ASK_TIMEOUT_MS;
    const pollMs = options.pollMs ?? POLL_MS;
    let chatId: number | null = null;

    try {
      const chat = await this.chats.createChat(
        userId,
        { model: options.model },
        options.purpose,
      );

      chatId = chat.id;
      await this.chats.renameChat(chat.id, userId, options.title);

      const { assistantMessage } = await this.chats.sendMessage(
        chat.id,
        userId,
        options.prompt,
      );
      const deadline = Date.now() + timeoutMs;

      while (Date.now() < deadline) {
        const answer = (await this.chats.listMessages(chat.id, userId)).find(
          (message) =>
            message.id === assistantMessage.id &&
            message.role === ChatMessageRole.Assistant,
        );

        if (answer?.status === ChatMessageStatus.Complete)
          return answer.content;
        if (answer?.status === ChatMessageStatus.Failed) return null;

        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }

      return null;
    } catch (error) {
      this.logger.warn(
        `Could not ask ${options.model} (${options.purpose}): ${error instanceof Error ? error.message : String(error)}`,
      );

      return null;
    } finally {
      if (chatId !== null) {
        await this.chats.removeChat(chatId, userId).catch(() => undefined);
      }
    }
  }
}
