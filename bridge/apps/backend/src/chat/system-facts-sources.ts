import { Injectable } from '@nestjs/common';

import type { FailedRun, RunDetail } from './system-facts';

// What the chat's system facts (A11) need from the satellites, as interfaces the core owns (CORE-SPLIT decision D2): chat lives in the core and must
// not import a satellite, so `improve` and `boards` REGISTER their part here at start-up. In a process without them (the core alone, after the
// split) the source is simply missing, and the facts say so instead of reporting «nothing is failing».

/** A run of Improve/Loop as the facts show it. */
export type FactsRun = NonNullable<RunDetail['run']>;

export interface FactsRecentRun {
  id: number;
  status: string;
  model: string;
  title: string;
  at: Date;
}

export interface ImproveFactsSource {
  failedRuns(userId: number, since: Date, take: number): Promise<FailedRun[]>;
  awaitingAnswers(userId: number): Promise<number>;
  run(userId: number, id: number): Promise<FactsRun | null>;
  recent(
    userId: number,
    take: number,
    status?: string,
  ): Promise<FactsRecentRun[]>;
}

/** The boards' drift view, the part the facts print (boards/drift.ts DriftView fits it). */
export interface DriftFacts {
  status?: string;
  items: { id?: string; level: string; subject: string; text: string }[];
}

export interface DriftFactsSource {
  view(userId: number, now: Date): Promise<DriftFacts | null>;
}

/** A topic a satellite can answer about in the chat (Income: «что по доходу / грантам / идеям»): facts put in front of the model when the owner's
 * message is about it. Read-only; the text is the satellite's to word (and to anonymise, when its rules say so). */
export interface TopicFactsSource {
  readonly name: string;
  matches(text: string): boolean;
  /** The facts, or null when there is nothing to say. Must not throw for «nothing»; a throw is logged and the turn goes on without it. */
  render(userId: number, now: Date): Promise<string | null>;
}

@Injectable()
export class SystemFactsSources {
  private readonly topicSources: TopicFactsSource[] = [];

  registerTopic(source: TopicFactsSource): void {
    if (!this.topicSources.some((known) => known.name === source.name))
      this.topicSources.push(source);
  }

  get topics(): readonly TopicFactsSource[] {
    return this.topicSources;
  }

  private improveSource: ImproveFactsSource | null = null;
  private driftSource: DriftFactsSource | null = null;

  registerImprove(source: ImproveFactsSource): void {
    this.improveSource = source;
  }

  registerDrift(source: DriftFactsSource): void {
    this.driftSource = source;
  }

  get improve(): ImproveFactsSource | null {
    return this.improveSource;
  }

  get drift(): DriftFactsSource | null {
    return this.driftSource;
  }
}
