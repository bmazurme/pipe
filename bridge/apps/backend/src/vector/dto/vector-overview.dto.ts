import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import {
  MAX_QUESTIONS_PER_DAY,
  MAX_SPRINT_ITEMS,
  MIN_SPRINT_ITEMS,
  MODEL_CHOICES,
} from '../vector-defaults';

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
  /** `counters`, `model:<name>` or `manual` (the owner set the level by hand). */
  method: string | null;
  /** The model's one-line reason, or the owner's own note for a manual level. */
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

export class SkillLevelDto {
  /** 0 = «I do not have it at all» … 5 = mastery. */
  @ApiProperty({ minimum: 0, maximum: 5 })
  @IsInt()
  @Min(0)
  @Max(5)
  level: number;

  /** Why the owner thinks so; shown next to the level. */
  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

// Every field is optional: the page sends what changed. The cross-field rules (from < to, the ones that depend on the current values) are checked by the service.
export class UpdateVectorSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** The models that build the profile, in order (a pool: the next one is tried when one does not answer). */
  @ApiPropertyOptional({ enum: MODEL_CHOICES, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MODEL_CHOICES.length)
  @IsIn(MODEL_CHOICES, { each: true })
  models?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  llmEnabled?: boolean;

  /** Whether a model may READ the answers of the interview. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  answersToModel?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_QUESTIONS_PER_DAY })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUESTIONS_PER_DAY)
  questionsPerDay?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 23 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(23)
  questionFromHour?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 24 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  questionToHour?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  sprintEnabled?: boolean;

  /** 1 = Monday … 7 = Sunday. */
  @ApiPropertyOptional({ minimum: 1, maximum: 7 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  sprintWeekday?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 21 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(21)
  sprintHour?: number;

  @ApiPropertyOptional({
    minimum: MIN_SPRINT_ITEMS,
    maximum: MAX_SPRINT_ITEMS,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_SPRINT_ITEMS)
  @Max(MAX_SPRINT_ITEMS)
  sprintItems?: number;

  /** An IANA zone, e.g. `Europe/Moscow`. */
  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;
}
