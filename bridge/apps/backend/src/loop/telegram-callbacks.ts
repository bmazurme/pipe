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
