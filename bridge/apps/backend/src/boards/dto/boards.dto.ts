import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,98}$/;
export const SHA_PATTERN = /^[0-9a-f]{40}$/;
// Paths that may appear in a report: a file in the repository's infra/, and where it is installed on the board.
export const REPO_PATH_PATTERN = /^infra\/[A-Za-z0-9_./-]+$/;
export const INSTALLED_PATH_PATTERN =
  /^(\/[A-Za-z0-9_./-]+|@BRIDGE_PI@\/[A-Za-z0-9_.-]+)$/;

export class ReportedScriptDto {
  @IsString()
  @MaxLength(300)
  @Matches(INSTALLED_PATH_PATTERN)
  installed: string;

  @IsString()
  @MaxLength(300)
  @Matches(REPO_PATH_PATTERN)
  repoPath: string;

  @IsIn(['current', 'outdated', 'missing'])
  status: 'current' | 'outdated' | 'missing';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  installedHash?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  mainHash?: string | null;
}

export const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;

export const WORKER_CONTAINER_PATTERN =
  /^pipe-worker-pi-[a-z0-9][a-z0-9-]{0,40}$/;

export class BoardWorkerDto {
  @IsString()
  @Matches(WORKER_CONTAINER_PATTERN)
  name: string;

  @IsString()
  @MaxLength(200)
  image: string;

  @IsBoolean()
  running: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  restartCount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  startedAt?: string;

  @IsOptional()
  @IsBoolean()
  oomKilled?: boolean;

  @IsOptional()
  @IsString()
  @Matches(DIGEST_PATTERN)
  digest?: string;
}

// What a board can say about itself besides its scripts (infra/boardagent `collect_health`): the root disk and the SSH door. Every field
// is optional — a probe that failed on the board is simply absent.
export class BoardHealthDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  diskUsedPct?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  diskFreeMb?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  inodesUsedPct?: number;

  @IsOptional()
  @IsBoolean()
  sshPasswordAuth?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sshAuthorizedKeys?: number;

  @IsOptional()
  @IsBoolean()
  sshdActive?: boolean;

  // The worker containers on this board (pipe-worker-pi-…): what «Обновить worker» acts on.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => BoardWorkerDto)
  workers?: BoardWorkerDto[];

  // Whether infra/worker-egress is applied on this board (agent version 5+, only boards that run workers).
  @IsOptional()
  @IsBoolean()
  workerEgress?: boolean;

  // What `stable` of the worker image is in the registry now (agent version 6+).
  @IsOptional()
  @IsString()
  @Matches(DIGEST_PATTERN)
  workerImageLatest?: string;
}

// What a board's agent posts about itself.
// A board's own alert, relayed by bridge (infra/notify's notify-telegram, when its direct way to Telegram does not answer).
export class BoardAlertDto {
  @IsString()
  @Matches(HOST_PATTERN)
  host: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(4000)
  text: string;

  @IsOptional()
  @IsBoolean()
  urgent?: boolean;
}

export class BoardReportDto {
  @IsString()
  @Matches(HOST_PATTERN)
  host: string;

  @IsString()
  @Matches(SHA_PATTERN)
  mainSha: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  agentVersion?: string;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ReportedScriptDto)
  scripts: ReportedScriptDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => BoardHealthDto)
  health?: BoardHealthDto;
}

export class UpdateResultDto {
  @IsBoolean()
  ok: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  message?: string;
}

// R2: the owner's switches for updating the workers (`enabled`) and the boards' scripts (`scripts`) by itself, and the window in which they may.
export class SaveAutoUpdateDto {
  @IsBoolean()
  enabled: boolean;

  // Left out = unchanged (an older client that only knows the worker switch).
  @IsOptional()
  @IsBoolean()
  scripts?: boolean;

  @IsString()
  @MaxLength(16)
  window: string;

  @IsString()
  @MaxLength(64)
  timezone: string;
}
