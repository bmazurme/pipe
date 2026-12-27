import { Injectable } from '@nestjs/common';

import type { InboxItem } from './inbox';

// Items other modules add to the Inbox — as an interface the Inbox owns, so it imports none of them: a module that has something for the owner to
// look at REGISTERS a source here at start-up (Income does). Its items come with kind `module`; their ids are prefixed with the source's name, so two
// modules cannot collide. A source that throws is named among «Не удалось проверить», like the Inbox's own sources.
export interface InboxSource {
  /** Shown to the owner when it cannot be asked; also the prefix of its items' ids. */
  readonly name: string;
  items(userId: number, now: Date): Promise<Array<Omit<InboxItem, 'kind'>>>;
}

@Injectable()
export class InboxSources {
  private readonly sources: InboxSource[] = [];

  register(source: InboxSource): void {
    if (!this.sources.some((known) => known.name === source.name))
      this.sources.push(source);
  }

  list(): readonly InboxSource[] {
    return this.sources;
  }
}
