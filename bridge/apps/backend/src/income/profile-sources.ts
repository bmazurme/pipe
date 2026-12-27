import { Injectable } from '@nestjs/common';

// Where the Income module takes the owner's profile from — as interfaces Income owns, so it imports no other satellite. A module that has a profile
// (Vector: skills from GitHub, the interview and uploads; directions with demand) REGISTERS a source here at start-up. Income never knows who they are:
// in a process without them the list is empty and the profile is the owner's own text alone (the pool's last member, always there).

export interface ProfileSkill {
  name: string;
  /** The group it belongs to, as the source names it («Техническая компетенция»). */
  area: string;
  /** 0..5. */
  level: number;
  /** 0..1: how much the evidence supports the level. */
  confidence: number;
}

export interface ProfileDirection {
  /** 1, 2 or 3 years. */
  horizonYears: number;
  name: string;
  /** 0..1: how well the profile fits it. */
  fit: number;
  /** 0..1, null = not measured. */
  demand: number | null;
  /** The change of demand, null = no trend yet. */
  momentum: number | null;
}

export interface OwnerProfile {
  /** When the source last rebuilt it; null = unknown. */
  updatedAt: Date | null;
  skills: ProfileSkill[];
  directions: ProfileDirection[];
}

export interface IncomeProfileSource {
  /** Shown to the owner: «Vector». */
  readonly name: string;
  /** null = the source has no profile yet. Throws when it cannot be read. */
  read(): Promise<OwnerProfile | null>;
}

@Injectable()
export class IncomeProfileSources {
  private readonly sources: IncomeProfileSource[] = [];

  register(source: IncomeProfileSource): void {
    if (!this.sources.some((known) => known.name === source.name)) {
      this.sources.push(source);
    }
  }

  list(): readonly IncomeProfileSource[] {
    return this.sources;
  }
}
