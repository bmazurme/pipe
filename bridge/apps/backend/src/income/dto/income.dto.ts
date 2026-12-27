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
  MinLength,
  ValidateIf,
} from 'class-validator';

import {
  MAX_CHECK_TEXT_LENGTH,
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
