import { Injectable, Logger } from '@nestjs/common';

import {
  composeFacts,
  type FactBlock,
  type FactSource,
  FACT_SOURCE_TIMEOUT_MS,
} from './fact-source';
import {
  ChannelsSource,
  ClaudeLimitsSource,
  ClusterStateSource,
  RepoStateSource,
} from './sources';

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

// Which sources a task needs, and the one block of text that carries what they read. Never throws and never waits long: facts are an addition to
// a run, never a reason to lose it or to delay it (a source that fails or is slow is left out, and the run says nothing about it).
@Injectable()
export class FactSourcesService {
  private readonly logger = new Logger(FactSourcesService.name);
  private readonly sources: FactSource[];
  // Replaceable, so a test does not wait out the real time.
  timeoutMs = FACT_SOURCE_TIMEOUT_MS;

  constructor(
    channels: ChannelsSource,
    repoState: RepoStateSource,
    claudeLimits: ClaudeLimitsSource,
    clusterState: ClusterStateSource,
  ) {
    this.sources = [channels, repoState, claudeLimits, clusterState];
  }

  // The ids of the sources this task calls for (no I/O).
  wanted(task: string): string[] {
    return this.sources
      .filter((source) => this.safely(() => source.wants(task), false))
      .map((source) => source.id);
  }

  // The block for a task; '' when no source is called for or none could say anything.
  async describeFor(userId: number, task: string): Promise<string> {
    const fired = this.sources.filter((source) =>
      this.safely(() => source.wants(task), false),
    );

    if (fired.length === 0) return '';

    const blocks = await Promise.all(
      fired.map((source) => this.read(source, { userId, task })),
    );

    return composeFacts(blocks);
  }

  private async read(
    source: FactSource,
    context: { userId: number; task: string },
  ): Promise<FactBlock> {
    let timer: NodeJS.Timeout | undefined;

    try {
      const text = await Promise.race([
        source.describe(context),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`no answer in ${this.timeoutMs} ms`)),
            this.timeoutMs,
          );
        }),
      ]);

      return { id: source.id, text };
    } catch (error) {
      this.logger.warn(
        `Facts source ${source.id} skipped: ${errorText(error)}`,
      );

      return { id: source.id, text: '' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private safely<T>(run: () => T, fallback: T): T {
    try {
      return run();
    } catch {
      return fallback;
    }
  }
}
