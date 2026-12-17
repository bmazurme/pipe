import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ALL_CATEGORIES } from '../analysis';
import { DECLINE_REASONS, type DeclineReason } from '../improve-shared';

// Each issue number / index can start a paid worker run or file a GitHub issue.
export const MAX_BATCH_ISSUES = 20;
export const MAX_ITEM_INDICES = 50;

export class StartRunDto {
  @IsInt()
  @Min(1)
  issueNumber: number;

  @IsString()
  model: string;

  // A saved Context (the Context page) to hand to this run's worker, like a schedule's; null/absent = none.
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  contextId?: number | null;
}

export class CreateImproveIssueDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  body?: string;

  @IsOptional()
  @IsString()
  model?: string;

  @IsOptional()
  @IsBoolean()
  start?: boolean;

  // A saved Context (the Context page) to hand to this run's worker, like a schedule's; null/absent = none.
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  contextId?: number | null;
}

export class StartPrFixDto {
  @IsInt()
  @Min(1)
  prNumber: number;

  @IsString()
  @MinLength(3)
  @MaxLength(4000)
  instruction: string;

  @IsString()
  model: string;
}

export class SaveKnowledgeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  title: string;

  @IsString()
  @MinLength(1)
  @MaxLength(6000)
  text: string;

  @IsIn(['claude-md', 'docs'])
  target: 'claude-md' | 'docs';

  // Where it came from, for the pull request's description ("вопрос 12-3", "Context «Правила»").
  @IsOptional()
  @IsString()
  @MaxLength(300)
  source?: string;
}

export class StartPrMergeDto {
  @IsInt()
  @Min(1)
  prNumber: number;
}

export class SaveScheduleDto {
  @IsString()
  @MaxLength(100)
  name: string;

  @IsBoolean()
  enabled: boolean;

  @IsInt()
  @Min(0)
  @Max(23)
  hour: number;

  @IsInt()
  @Min(0)
  @Max(59)
  minute: number;

  @IsString()
  @MaxLength(64)
  timezone: string;

  // ISO weekdays (1 = Mon … 7 = Sun) to fire on; absent or null = every day.
  @ApiPropertyOptional({ type: [Number], nullable: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  weekdays?: number[] | null;

  @IsInt()
  @Min(1)
  @Max(20)
  count: number;

  @IsString()
  model: string;

  @IsOptional()
  @IsString()
  @Matches(/^[\w.\- ]{1,64}$/)
  label?: string;

  // 'issues' (default) runs the oldest open issues; 'analysis' runs an analysis.
  @IsOptional()
  @IsIn(['issues', 'analysis'])
  kind?: 'issues' | 'analysis';

  // Analysis only; empty/absent = all five directions.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ALL_CATEGORIES.length)
  @ArrayUnique()
  @IsString({ each: true })
  categories?: string[];

  @IsOptional()
  @IsBoolean()
  autoCreateIssues?: boolean;

  @IsOptional()
  @IsBoolean()
  autoStartIssues?: boolean;

  // Analysis only: skip the night when the base branch has no new commits since the last analysis.
  @IsOptional()
  @IsBoolean()
  onlyOnNewCommits?: boolean;

  // A saved Context to attach to every run; null/absent = none.
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  contextId?: number | null;
}

export class StartAnalysisDto {
  @IsString()
  model: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ALL_CATEGORIES.length)
  @ArrayUnique()
  @IsString({ each: true })
  categories?: string[];

  // File the proposals as GitHub issues straight away.
  @IsOptional()
  @IsBoolean()
  autoCreate?: boolean;

  // File the proposals AND start a run for each (implies autoCreate).
  @IsOptional()
  @IsBoolean()
  autoStart?: boolean;

  // A saved Context (the Context page) to hand to this run's worker, like a schedule's; null/absent = none.
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  contextId?: number | null;
}

export class StartManyDto {
  @IsArray()
  @ArrayMaxSize(MAX_BATCH_ISSUES)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  issueNumbers: number[];

  @IsString()
  model: string;

  // A saved Context (the Context page) to hand to this run's worker, like a schedule's; null/absent = none.
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  contextId?: number | null;
}

export class StartItemsDto {
  @IsString()
  model: string;

  // Which proposals to take into work; absent = all.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ITEM_INDICES)
  @IsInt({ each: true })
  @Min(0, { each: true })
  indices?: number[];

  // A saved Context (the Context page) to hand to this run's worker, like a schedule's; null/absent = none.
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  contextId?: number | null;
}

export class CreateIssuesDto {
  // Which proposals to file (indices into the run's items); absent = all.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ITEM_INDICES)
  @IsInt({ each: true })
  @Min(0, { each: true })
  indices?: number[];
}

export class SaveSettingsDto {
  // null switches auto-start off.
  @IsOptional()
  @Type(() => String)
  @IsString()
  autoStartModel?: string | null;

  // Fix CI on the pull requests Improve opened (a worker on the PR's branch, at most twice per PR).
  @IsOptional()
  @IsBoolean()
  autoRepairCi?: boolean;

  // Close an Improve PR that conflicts with the base and do its issue again on the current base (once per issue).
  @IsOptional()
  @IsBoolean()
  autoRedoConflicts?: boolean;

  // A6: read the task with a cheap model before the run and wait for the owner's answers to what is blocking: off, costly (a model chosen by
  // name that is not Haiku), always.
  @IsOptional()
  @IsIn(['off', 'costly', 'always'])
  clarifyBeforeRun?: 'off' | 'costly' | 'always';

  // A13: plan a task of tier 3–4 first and wait for the owner's yes.
  @IsOptional()
  @IsBoolean()
  planBeforeRun?: boolean;

  // File a diagnosis issue on GitHub for a failure cause that repeats three times in a week (no `loop` label — a person reads it).
  @IsOptional()
  @IsBoolean()
  autoFileFailureIssues?: boolean;

  // The model that checks the result of every run that changes the repository (worker/src/review.ts); null = no check; a missing field keeps what is stored.
  @IsOptional()
  @IsString()
  @MaxLength(16)
  reviewModel?: string | null;

  // A9: when a run on a cheap model fails, or CI stays red after the automatic repairs, try once more on the model a step up.
  @IsOptional()
  @IsBoolean()
  escalateOnFailure?: boolean;

  // A9: no step up for a task that has already cost this much (USD, all its runs), nor while the last 24 hours of Improve runs have.
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000)
  escalationCapTaskUsd?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10000)
  escalationCapDayUsd?: number;

  // The weekly budget of Improve runs (USD, the CLI's figure): a warning at 80 %, the automation on pause at 100 %. 0 switches it off; a missing field keeps what is stored.
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000)
  weeklyBudgetUsd?: number;

  // The brake on automatic issue filing (improve-throttle.ts). A missing field keeps what is stored.
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  minValue?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  maxOpenPerCategory?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  dailyIssueCap?: number;
}

export class DeclineItemDto {
  @ApiProperty({ enum: DECLINE_REASONS })
  @IsIn(DECLINE_REASONS)
  reason: DeclineReason;
}
