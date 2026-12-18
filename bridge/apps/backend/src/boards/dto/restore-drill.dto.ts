import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

import { HOST_PATTERN } from './boards.dto';

const BIG = 1e15;

// What the drill found when it looked for the restored database's files in the file backup (see UploadsCheck in restore-drill.ts).
export class UploadsCheckDto {
  @IsInt()
  @Min(0)
  @Max(BIG)
  rows: number;

  @IsInt()
  @Min(0)
  @Max(BIG)
  found: number;

  @IsInt()
  @Min(0)
  @Max(BIG)
  binned: number;

  @IsInt()
  @Min(0)
  @Max(BIG)
  mismatched: number;

  @IsInt()
  @Min(0)
  @Max(BIG)
  missing: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  sample?: string[];
}

// What infra/backup/restore-drill.sh posts when a drill ends — a failed one too (`ok: false` and `error`): a drill that could not run is exactly
// the news the Dashboard exists for.
export class RestoreDrillReportDto {
  // What was restored when it is not the main database dump (the other site's dump, a notes/places database). Absent = the main dump.
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9._-]{0,31}$/)
  source?: string | null;

  // Where the drill ran (a workstation or a board), not where the backup came from.
  @IsString()
  @Matches(HOST_PATTERN)
  host: string;

  @IsBoolean()
  ok: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  backupCreatedAt?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(86_400)
  restoreSeconds?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  tables?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(BIG)
  rows?: number | null;

  // Absent: the files were not looked for (no file copy reachable from where the drill ran).
  @IsOptional()
  @ValidateNested()
  @Type(() => UploadsCheckDto)
  uploads?: UploadsCheckDto | null;

  // table name → exact row count; the service drops anything that is not a plain name and a non-negative integer.
  @IsOptional()
  @IsObject()
  counts?: Record<string, number> | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  lastMigration?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  error?: string | null;
}
