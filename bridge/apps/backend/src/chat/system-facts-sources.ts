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

@Injectable()
export class SystemFactsSources {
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
