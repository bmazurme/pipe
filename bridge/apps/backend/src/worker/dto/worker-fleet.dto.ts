import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import {
  WORKER_CAPABILITIES,
  WORKER_VPN_SOURCES,
  type WorkerCapability,
  type WorkerVpnSource,
} from '../capabilities';
import type { ClaudeLimits } from '../claude-limits';
import {
  describeVless,
  maskProxyUrl,
  proxyHasCredentials,
} from '../vless-link';
import { JobModel } from '../entities/job.entity';
import type { KeyProbeTargetDto } from './key-probe.dto';
import { Worker } from '../entities/worker.entity';

export const LIMITS_REFRESH_OPTIONS = [0, 15, 30, 60, 120];

// What the owner can set for a worker; every field is optional on update and applies the next time the worker polls.
class WorkerSettingsDto {
  // null = all models.
  @ApiPropertyOptional({ enum: JobModel, isArray: true, nullable: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(JobModel, { each: true })
  models?: JobModel[] | null;

  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(300)
  pollIntervalSec?: number;

  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(14_400)
  jobTimeoutSec?: number;

  // HTTP proxy for reaching AI providers; empty string or null = direct.
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Matches(/^(https?:\/\/\S+)?$/, {
    message: 'proxyUrl must be an http(s) URL',
  })
  proxyUrl?: string | null;

  @IsOptional()
  @IsBoolean()
  chatEnabled?: boolean;

  // false = chat only: the worker takes no jobs.
  @IsOptional()
  @IsBoolean()
  jobsEnabled?: boolean;

  // The stored Claude token this worker uses when a job picked none; null = the account's first.
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  claudeCredentialId?: number | null;

  // The worker's own VPN: a vless:// Reality link; empty string or null = no VPN. Never returned by any route but the
  // worker's own settings fetch.
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  vpnLink?: string | null;

  // Where the tunnel comes from: the worker's own link (default), a connection of the VPN page, or the page's active one.
  @ApiPropertyOptional({ enum: WORKER_VPN_SOURCES })
  @IsOptional()
  @IsIn(WORKER_VPN_SOURCES)
  vpnSource?: WorkerVpnSource;

  // The VPN page connection for vpnSource 'connection'.
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  vpnConnectionId?: number | null;

  // Minutes between automatic probes of the Claude plan limits; 0 = only on request.
  @IsOptional()
  @IsIn(LIMITS_REFRESH_OPTIONS)
  limitsRefreshMin?: number;

  // What this worker can do besides running a model (e.g. 'fusion': it runs next to Fusion 360); empty = nothing special.
  @ApiPropertyOptional({ enum: WORKER_CAPABILITIES, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(WORKER_CAPABILITIES.length)
  @IsIn(WORKER_CAPABILITIES, { each: true })
  capabilities?: WorkerCapability[];
}

export class CreateWorkerDto extends WorkerSettingsDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u, {
    message:
      'name may contain letters, digits, spaces, dots, dashes and underscores',
  })
  name: string;
}

export class UpdateWorkerDto extends WorkerSettingsDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u, {
    message:
      'name may contain letters, digits, spaces, dots, dashes and underscores',
  })
  name?: string;

  // false = paused.
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class EnrollWorkerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  code: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  hostname?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  version?: string;
}

// pending = created, the enrollment code not used yet · offline = enrolled, not heard from lately · idle = ready for
// work · busy = running a job · paused = switched off by the owner.
export type WorkerState = 'pending' | 'offline' | 'idle' | 'busy' | 'paused';

export class WorkerResponseDto {
  // null for a legacy worker (it authenticates with a personal API key and is only known by name).
  id: number | null;
  name: string;
  kind: 'managed' | 'legacy';
  state: WorkerState;
  enabled: boolean;
  lastSeenAt: Date | null;
  activeJobs: number;
  hostname: string | null;
  version: string | null;
  // null = all models.
  @ApiProperty({ enum: JobModel, isArray: true, nullable: true })
  models: JobModel[] | null;
  pollIntervalSec: number;
  jobTimeoutSec: number;
  // Credentials in the URL (user:pass@) are masked; only the worker's own config fetch gets the real value.
  proxyUrl: string | null;
  proxyHasCredentials: boolean;
  chatEnabled: boolean;
  jobsEnabled: boolean;
  // The Claude token this worker uses by default, or null (the account's first).
  claudeCredentialId: number | null;
  // host:port of the worker's VPN server, or null — the link itself is never shown again.
  vpnHost: string | null;
  @ApiProperty({ enum: WORKER_VPN_SOURCES })
  vpnSource: WorkerVpnSource;
  // The VPN page connection this worker uses ('connection'), or the one it follows ('active'); null when it has none.
  vpnConnectionId: number | null;
  vpnConnectionName: string | null;
  limitsRefreshMin: number;
  @ApiProperty({ enum: WORKER_CAPABILITIES, isArray: true })
  capabilities: WorkerCapability[];
  // When the owner last asked for a refresh (null = never) — the card shows "requested" until a newer report arrives.
  limitsRefreshRequestedAt: Date | null;
  keyPrefix: string | null;
  // The one-time code is still valid (shown only when it was issued, never listed).
  enrollmentPending: boolean;
  enrollmentExpiresAt: Date | null;
  createdAt: Date | null;
  // The Claude plan limits the last run on this worker reported, or null before any run did.
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  claudeLimits: ClaudeLimits | null;

  static fromWorker(
    worker: Worker,
    activeJobs: number,
    isOnline: boolean,
    now: Date,
    vpnConnection: { id: number; name: string; host: string } | null = null,
  ): WorkerResponseDto {
    const enrolled = worker.keyHash !== null;
    const state: WorkerState = !enrolled
      ? 'pending'
      : !worker.enabled
        ? 'paused'
        : !isOnline
          ? 'offline'
          : activeJobs > 0
            ? 'busy'
            : 'idle';

    return {
      id: worker.id,
      name: worker.name,
      kind: 'managed',
      state,
      enabled: worker.enabled,
      lastSeenAt: worker.lastSeenAt,
      activeJobs,
      hostname: worker.hostname,
      version: worker.version,
      models: worker.models,
      pollIntervalSec: worker.pollIntervalSec,
      jobTimeoutSec: worker.jobTimeoutSec,
      proxyUrl: maskProxyUrl(worker.proxyUrl),
      proxyHasCredentials: proxyHasCredentials(worker.proxyUrl),
      chatEnabled: worker.chatEnabled,
      jobsEnabled: worker.jobsEnabled,
      claudeCredentialId: worker.claudeCredentialId ?? null,
      vpnHost:
        worker.vpnSource === 'link'
          ? describeVless(worker.vpnLink)
          : (vpnConnection?.host ?? null),
      vpnSource: worker.vpnSource ?? 'link',
      vpnConnectionId: vpnConnection?.id ?? null,
      vpnConnectionName: vpnConnection?.name ?? null,
      limitsRefreshMin: worker.limitsRefreshMin ?? 0,
      capabilities: worker.capabilities ?? [],
      limitsRefreshRequestedAt: worker.limitsRefreshRequestedAt ?? null,
      keyPrefix: worker.keyPrefix,
      enrollmentPending:
        !enrolled &&
        worker.enrollExpiresAt !== null &&
        worker.enrollExpiresAt.getTime() > now.getTime(),
      enrollmentExpiresAt: worker.enrollExpiresAt,
      createdAt: worker.createdAt,
      claudeLimits: worker.claudeLimits ?? null,
    };
  }

  static legacy(
    name: string,
    lastSeenAt: Date,
    activeJobs: number,
    isOnline: boolean,
  ): WorkerResponseDto {
    return {
      id: null,
      name,
      kind: 'legacy',
      state: !isOnline ? 'offline' : activeJobs > 0 ? 'busy' : 'idle',
      enabled: true,
      lastSeenAt,
      activeJobs,
      hostname: null,
      version: null,
      models: null,
      pollIntervalSec: 10,
      jobTimeoutSec: 1800,
      proxyUrl: null,
      proxyHasCredentials: false,
      chatEnabled: true,
      jobsEnabled: true,
      keyPrefix: null,
      enrollmentPending: false,
      enrollmentExpiresAt: null,
      createdAt: null,
      claudeLimits: null,
      claudeCredentialId: null,
      vpnHost: null,
      vpnSource: 'link',
      vpnConnectionId: null,
      vpnConnectionName: null,
      limitsRefreshMin: 0,
      capabilities: [],
      limitsRefreshRequestedAt: null,
    };
  }
}

// Returned once, when a worker is created or its enrollment code is renewed — the code is not stored in the clear.
export class CreatedWorkerResponseDto {
  worker: WorkerResponseDto;
  enrollCode: string;
  enrollExpiresAt: Date;
}

// Returned once, to the worker that redeems a code.
export class EnrolledWorkerResponseDto {
  workerId: number;
  name: string;
  key: string;
}

// What a worker fetches before every poll: the owner's settings for it.
export class WorkerConfigResponseDto {
  id: number;
  name: string;
  enabled: boolean;
  @ApiProperty({ enum: JobModel, isArray: true, nullable: true })
  models: JobModel[] | null;
  pollIntervalSec: number;
  jobTimeoutSec: number;
  proxyUrl: string | null;
  chatEnabled: boolean;
  // false = chat only: the worker does not even ask for jobs (and bridge would not give it one).
  jobsEnabled: boolean;
  // The VPN link, for this worker only (its key authenticates the fetch): the worker starts its own tunnel with it.
  vpnLink: string | null;
  // The whole pool the tunnel balances over (vpnLink is its first); empty = no VPN.
  vpnLinks: string[];
  // The links of the connections kept as a COLD standby behind the pool: a tunnel uses them only while every link of the pool is dead. Only a
  // worker that follows the active connection gets any; an older worker ignores the field.
  vpnStandbyLinks: string[];
  // Probing the plan limits: the interval (0 = only on request), the last request, and — only while a probe is due — the token
  // to probe with (this worker's own, resolved like for a job). Absent/null when there is nothing to do.
  limitsRefreshMin: number;
  limitsRefreshRequestedAt: Date | null;
  limitProbe: { claudeToken: string } | null;
  // The stored API keys this worker should try now, with what it needs to send the request (empty when none is due). See provider-key-probe.ts.
  keyProbes: KeyProbeTargetDto[];
  // What this worker is set up to do besides running a model (see capabilities.ts).
  @ApiProperty({ enum: WORKER_CAPABILITIES, isArray: true })
  capabilities: WorkerCapability[];
}

export class DeletedWorkerResponseDto {
  // Jobs this worker was running at that moment: they are marked failed.
  failedJobs: number;
}
