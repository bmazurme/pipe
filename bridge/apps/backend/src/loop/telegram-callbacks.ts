import { Injectable } from '@nestjs/common';

import { redactChatText } from '../logs/redact';

// Inline-button actions that belong to other modules (loop cannot import them: Improve imports loop). A module registers a prefix —
// `plan` handles `plan:ok:12` — and gets the rest of the button's data; what it returns is sent to the owner. Only the owner's chat ever
// reaches this (TelegramCommandsService checks that first).
@Injectable()
export class TelegramCallbackRegistry {
  private readonly handlers = new Map<
    string,
    (rest: string) => Promise<string>
  >();

  register(prefix: string, handler: (rest: string) => Promise<string>): void {
    this.handlers.set(prefix, handler);
  }

  /** The text to answer with, or null when no module owns this button. Never throws: a failing handler answers with its failure. */
  async dispatch(data: string): Promise<string | null> {
    const at = data.indexOf(':');
    const handler = this.handlers.get(at === -1 ? data : data.slice(0, at));

    if (!handler) return null;

    try {
      return await handler(at === -1 ? '' : data.slice(at + 1));
    } catch (error) {
      return `⛔ ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

// Slash commands that belong to other modules, for the same reason as the buttons above. A module registers a command word — `/habr` — and gets the
// rest of the line; what it returns is sent to the owner (null = «not mine», the next one is tried). Only the owner's chat ever reaches this.
@Injectable()
export class TelegramCommandRegistry {
  private readonly handlers = new Map<
    string,
    (args: string) => Promise<string>
  >();

  register(command: string, handler: (args: string) => Promise<string>): void {
    this.handlers.set(command.toLowerCase(), handler);
  }

  /** The text to answer with, or null when no module owns this command. Never throws: a failing handler answers with its failure. */
  async dispatch(command: string, args: string): Promise<string | null> {
    const handler = this.handlers.get(command.toLowerCase());

    if (!handler) return null;

    try {
      return await handler(args);
    } catch (error) {
      return `⛔ ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /** The command words that are registered, for /help. */
  list(): string[] {
    return [...this.handlers.keys()].sort();
  }
}

export interface TelegramReply {
  /** What the owner wrote, trimmed, with every credential-shaped value already hidden. */
  text: string;
  /** The message the owner replied to (Telegram's «Reply»), or null for a plain message. */
  replyToMessageId: number | null;
}

// A longer answer is not an answer to a question; it is refused (with the reason) instead of being cut in the middle of a sentence.
export const MAX_REPLY_CHARS = 4000;

// Free text from the owner — not a command, not a button — for the module that is waiting for it (the Vector module's interview asks a question
// and the answer is the next message, or a Reply to that message). A module registers a handler that is asked in registration order; it says
// whether the text is for it (the string to answer with) or not (null: no open question, or the Reply is to another module's message), and the
// first module that takes it wins. With nobody registered, or nobody taking it, the text is ignored exactly as before. Only the owner's chat ever
// reaches this, and what a module gets has been through `redactChatText`: a key pasted into an answer is never stored.
@Injectable()
export class TelegramReplyRegistry {
  private readonly handlers = new Map<
    string,
    (reply: TelegramReply) => Promise<string | null>
  >();

  register(
    module: string,
    handler: (reply: TelegramReply) => Promise<string | null>,
  ): void {
    this.handlers.set(module, handler);
  }

  /** The text to answer with, or null when nobody is waiting for it. Never throws: a failing handler answers with its failure. */
  async dispatch(
    text: string,
    replyToMessageId: number | null = null,
  ): Promise<string | null> {
    if (this.handlers.size === 0) return null;

    const trimmed = text.trim();

    if (!trimmed) return null;

    if (trimmed.length > MAX_REPLY_CHARS) {
      return `⛔ Ответ слишком длинный (${trimmed.length} символов, не больше ${MAX_REPLY_CHARS}) — сократите и пришлите ещё раз.`;
    }

    const reply: TelegramReply = {
      text: redactChatText(trimmed),
      replyToMessageId,
    };

    for (const [module, handler] of this.handlers) {
      try {
        const answer = await handler(reply);

        if (answer !== null) return answer;
      } catch (error) {
        return `⛔ ${module}: ${error instanceof Error ? error.message : String(error)}`;
      }
    }

    return null;
  }

  /** The modules that wait for answers, for the tests and for /help. */
  list(): string[] {
    return [...this.handlers.keys()];
  }
}
