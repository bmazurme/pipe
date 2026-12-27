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
  Matches,
  MinLength,
  ValidateIf,
} from 'class-validator';

import {
  ASSET_KINDS,
  ASSET_STATUSES,
  type AssetKind,
  type AssetStatus,
} from '../entities/income-asset.entity';
import {
  MAX_CHECK_TEXT_LENGTH,
  MAX_GITHUB_LOGINS,
  MAX_PROFILE_TEXT_LENGTH,
  MAX_DIGEST_SIZE,
  MAX_HOURS_PER_WEEK,
  MAX_NOTE_LENGTH,
  MAX_TERM_LENGTH,
  MAX_WEEKLY_LLM_LIMIT,
  MIN_TERM_LENGTH,
  MODEL_CHOICES,
  REMOTE_MODES,
  type RemoteMode,
} from '../income-defaults';

export class IncomeSettingsDto {
  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  hoursPerWeek: number;

  @ApiProperty({ type: Number, nullable: true })
  minHourlyRate: number | null;

  @ApiProperty({ type: Number, nullable: true })
  minProjectBudget: number | null;

  @ApiProperty({ enum: REMOTE_MODES })
  remote: RemoteMode;

  @ApiProperty({ type: [String] })
  models: string[];

  @ApiProperty()
  weeklyLlmLimit: number;

  @ApiProperty()
  digestHour: number;

  @ApiProperty()
  digestSize: number;

  @ApiProperty({ description: '1 = понедельник … 7 = воскресенье' })
  ideasWeekday: number;

  @ApiProperty()
  timezone: string;

  @ApiProperty()
  profileText: string;

  @ApiProperty({ type: [String] })
  githubLogins: string[];
}

export class IncomeDictionaryEntryDto {
  @ApiProperty()
  id: number;

  @ApiProperty()
  term: string;

  @ApiProperty()
  placeholder: string;

  @ApiProperty()
  enabled: boolean;
}

export class IncomeNoteDto {
  @ApiProperty()
  id: number;

  @ApiProperty()
  text: string;

  @ApiProperty({ enum: ['page', 'telegram'] })
  source: 'page' | 'telegram';

  @ApiProperty()
  createdAt: string;
}

export class IncomeOverviewDto {
  @ApiProperty({ type: IncomeSettingsDto })
  settings: IncomeSettingsDto;

  @ApiProperty({ type: [IncomeDictionaryEntryDto] })
  dictionary: IncomeDictionaryEntryDto[];

  @ApiProperty({ type: [IncomeNoteDto] })
  notes: IncomeNoteDto[];

  @ApiProperty({ type: () => [IncomeAssetDto] })
  assets: IncomeAssetDto[];

  @ApiProperty({ type: [String] })
  modelChoices: string[];
}

export class UpdateIncomeSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_HOURS_PER_WEEK })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_HOURS_PER_WEEK)
  hoursPerWeek?: number;

  /** null = no limit. */
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 0 })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  minHourlyRate?: number | null;

  /** null = no limit. */
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 0 })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  minProjectBudget?: number | null;

  @ApiPropertyOptional({ enum: REMOTE_MODES })
  @IsOptional()
  @IsIn(REMOTE_MODES)
  remote?: RemoteMode;

  /** The models in order (a pool: the next one when one does not answer). */
  @ApiPropertyOptional({ enum: MODEL_CHOICES, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MODEL_CHOICES.length)
  @IsIn(MODEL_CHOICES, { each: true })
  models?: string[];

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_WEEKLY_LLM_LIMIT })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_WEEKLY_LLM_LIMIT)
  weeklyLlmLimit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 23 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(23)
  digestHour?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_DIGEST_SIZE })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_DIGEST_SIZE)
  digestSize?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 7 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  ideasWeekday?: number;

  /** The owner's own words about himself (the profile's last member of the pool). */
  @ApiPropertyOptional({ maxLength: MAX_PROFILE_TEXT_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PROFILE_TEXT_LENGTH)
  profileText?: string;

  /** GitHub accounts whose public repositories can be imported as assets. */
  @ApiPropertyOptional({ type: [String], maxItems: MAX_GITHUB_LOGINS })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_GITHUB_LOGINS)
  @Matches(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, { each: true })
  githubLogins?: string[];
}

export class CreateIncomeTermDto {
  @ApiProperty({ minLength: MIN_TERM_LENGTH, maxLength: MAX_TERM_LENGTH })
  @IsString()
  @MinLength(MIN_TERM_LENGTH)
  @MaxLength(MAX_TERM_LENGTH)
  term: string;

  /** Empty = generated (ANON_<n>). */
  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  placeholder?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateIncomeTermDto {
  @ApiPropertyOptional({
    minLength: MIN_TERM_LENGTH,
    maxLength: MAX_TERM_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MinLength(MIN_TERM_LENGTH)
  @MaxLength(MAX_TERM_LENGTH)
  term?: string;

  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  placeholder?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class CreateIncomeNoteDto {
  @ApiProperty({ maxLength: MAX_NOTE_LENGTH })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_NOTE_LENGTH)
  text: string;
}

export class IncomeCheckDto {
  @ApiProperty({ maxLength: MAX_CHECK_TEXT_LENGTH })
  @IsString()
  @MaxLength(MAX_CHECK_TEXT_LENGTH)
  text: string;
}

export class IncomeCheckResultDto {
  @ApiProperty({ description: 'The text as a model would see it' })
  text: string;

  @ApiProperty()
  replaced: number;

  @ApiProperty({
    type: [String],
    description:
      'Dictionary words still in the text, masked; non-empty = it would not be sent',
  })
  leaks: string[];
}

export class IncomeAssetDto {
  @ApiProperty()
  id: number;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: ASSET_KINDS })
  kind: AssetKind;

  @ApiProperty({ type: String, nullable: true })
  url: string | null;

  @ApiProperty()
  description: string;

  @ApiProperty({ enum: ASSET_STATUSES })
  status: AssetStatus;

  @ApiProperty({ enum: ['manual', 'github'] })
  source: 'manual' | 'github';
}

export class CreateIncomeAssetDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name: string;

  @ApiPropertyOptional({ enum: ASSET_KINDS })
  @IsOptional()
  @IsIn(ASSET_KINDS)
  kind?: AssetKind;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  @Matches(/^https?:\/\//, { message: 'Ссылка должна начинаться с http(s)://' })
  url?: string | null;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ enum: ASSET_STATUSES })
  @IsOptional()
  @IsIn(ASSET_STATUSES)
  status?: AssetStatus;
}

export class UpdateIncomeAssetDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ enum: ASSET_KINDS })
  @IsOptional()
  @IsIn(ASSET_KINDS)
  kind?: AssetKind;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  @Matches(/^https?:\/\//, { message: 'Ссылка должна начинаться с http(s)://' })
  url?: string | null;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ enum: ASSET_STATUSES })
  @IsOptional()
  @IsIn(ASSET_STATUSES)
  status?: AssetStatus;
}

export class IncomeImportResultDto {
  @ApiProperty()
  login: string;

  @ApiProperty()
  added: number;

  @ApiProperty()
  known: number;

  @ApiProperty({ type: String, nullable: true })
  error: string | null;
}

export class ProfileSkillDto {
  @ApiProperty()
  name: string;

  @ApiProperty()
  area: string;

  @ApiProperty()
  level: number;

  @ApiProperty()
  confidence: number;
}

export class ProfileDirectionDto {
  @ApiProperty()
  horizonYears: number;

  @ApiProperty()
  name: string;

  @ApiProperty()
  fit: number;

  @ApiProperty({ type: Number, nullable: true })
  demand: number | null;

  @ApiProperty({ type: Number, nullable: true })
  momentum: number | null;
}

export class ProfileSourceStatusDto {
  @ApiProperty()
  name: string;

  @ApiProperty({ enum: ['ok', 'empty', 'failed', 'standby'] })
  state: 'ok' | 'empty' | 'failed' | 'standby';

  @ApiProperty({ type: String, nullable: true })
  error: string | null;
}

export class IncomeProfileDto {
  @ApiProperty({ type: String, nullable: true })
  usedSource: string | null;

  @ApiProperty({ type: String, nullable: true })
  updatedAt: string | null;

  @ApiProperty({ type: [ProfileSkillDto] })
  skills: ProfileSkillDto[];

  @ApiProperty({ type: [ProfileDirectionDto] })
  directions: ProfileDirectionDto[];

  @ApiProperty({ type: [ProfileSourceStatusDto] })
  sources: ProfileSourceStatusDto[];

  @ApiProperty({ type: IncomeCheckResultDto })
  preview: IncomeCheckResultDto;
}
