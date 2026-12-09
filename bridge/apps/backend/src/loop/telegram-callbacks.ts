import { Injectable } from '@nestjs/common';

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
