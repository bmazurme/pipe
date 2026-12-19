import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';

// What the Vector page reads. Plain classes, so openapi.json describes them; the numbers are the module's own (levels 0..5, shares 0..1).

export class SkillViewDto {
  skillId: string;
  name: string;
  about: string;
  /** Null: no data for this skill («not measured», not zero). */
  level: number | null;
  confidence: number | null;
  evidenceCount: number;
  lastEvidenceAt: Date | null;
  /** `counters` or `model:<name>`. */
  method: string | null;
  note: string | null;
}

export class DimensionViewDto {
  id: string;
  title: string;
  /** Mean level of the measured skills; null when none is measured. */
  level: number | null;
  measured: number;
  total: number;
  skills: SkillViewDto[];
}

export class SourceViewDto {
  key: string;
  type: string;
  lastSyncAt: Date | null;
  lastOkAt: Date | null;
  lastError: string | null;
  items: number;
}

export class OpenQuestionDto {
  id: number;
  text: string;
  skillName: string;
  askedAt: Date;
}

export class QuestionsViewDto {
  answered: number;
  skipped: number;
  total: number;
  open: OpenQuestionDto | null;
}

export class GapViewDto {
  skillId: string;
  name: string;
  have: number;
  need: number;
}

export class ForecastLineDto {
  horizon: number;
  rank: number;
  directionName: string;
  fit: number;
  coverage: number;
  demand: number | null;
  momentum: number | null;
  sources: string[];
  gaps: GapViewDto[];
  unknown: string[];
  /** `rules` or `model:<name>`. */
  method: string;
  probability: number | null;
  assumptions: string[];
  indicators: string[];
  firstStep: string | null;
  interested: boolean;
}

export class ForecastViewDto {
  runAt: Date | null;
  lines: ForecastLineDto[];
}

export class SprintItemViewDto {
  id: number;
  position: number;
  /** `article` | `repo` | `practice`. */
  kind: string;
  skillName: string;
  title: string;
  url: string | null;
  minutes: number;
  why: string | null;
  /** 1 (👍) or -1 (👎); null = no reaction. */
  feedback: number | null;
  doneAt: Date | null;
}

export class SprintViewDto {
  weekKey: string;
  sentAt: Date | null;
  items: SprintItemViewDto[];
}

export class SettingsViewDto {
  enabled: boolean;
  models: string[];
  llmEnabled: boolean;
  answersToModel: boolean;
  newReposPrivate: boolean;
  githubLogins: string[];
  questionsPerDay: number;
  questionFromHour: number;
  questionToHour: number;
  sprintEnabled: boolean;
  sprintWeekday: number;
  sprintHour: number;
  sprintItems: number;
  timezone: string;
  chatTitle: string | null;
  lastSyncAt: Date | null;
  lastForecastAt: Date | null;
}

export class DimensionPointDto {
  dimension: string;
  level: number | null;
}

export class HistoryPointDto {
  at: Date;
  dimensions: DimensionPointDto[];
}

export class VectorOverviewDto {
  taxonomyVersion: number;
  settings: SettingsViewDto;
  dimensions: DimensionViewDto[];
  sources: SourceViewDto[];
  questions: QuestionsViewDto;
  forecast: ForecastViewDto;
  sprint: SprintViewDto | null;
  /** The profile's version history, oldest first, for the trend. */
  history: HistoryPointDto[];
}

export class EvidenceViewDto {
  id: number;
  sourceKey: string;
  text: string;
  weight: number;
  observedAt: Date;
}

export class UploadSkillDto {
  skillId: string;
  name: string;
  weight: number;
}

export class UploadResultDto {
  /** `cv` or `linkedin`. */
  kind: string;
  documents: string[];
  skipped: string[];
  items: number;
  skills: UploadSkillDto[];
}

export class GapCheckDto {
  skillId: string;
  name: string;
  then: number;
  need: number;
  now: number | null;
  closed: boolean;
}

export class HorizonCheckDto {
  horizon: number;
  directionName: string;
  thenFit: number;
  thenProbability: number | null;
  nowRank: number | null;
  nowFit: number | null;
  topNowName: string | null;
  /** `held` | `moved` | `fell` | `gone`. */
  verdict: string;
  gaps: GapCheckDto[];
}

export class SprintCheckDto {
  items: number;
  done: number;
  onGaps: number;
  doneOnGaps: number;
}

export class BacktestReportDto {
  ready: boolean;
  reason: string | null;
  thenAt: Date | null;
  nowAt: Date | null;
  days: number;
  horizons: HorizonCheckDto[];
  sprints: SprintCheckDto;
}

export class ForgetDto {
  /** Must be the word `forget`: a request without it does nothing. */
  @ApiProperty({ enum: ['forget'] })
  @IsIn(['forget'])
  confirm: 'forget';

  /** Also switch the module off, so it does not read GitHub again tomorrow (the default). */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  disable?: boolean;
}

export class ForgetCountDto {
  what: string;
  count: number;
}

export class ForgetResultDto {
  removed: ForgetCountDto[];
  disabled: boolean;
  notes: string[];
}
