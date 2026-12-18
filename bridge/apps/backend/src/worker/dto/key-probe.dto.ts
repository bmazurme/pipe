import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { KEY_PROBE_STATUSES } from '../provider-key-probe';

// What a worker reports after the smallest request it could make with a stored key.
export class KeyProbeResultDto {
  @IsIn([...KEY_PROBE_STATUSES])
  status: (typeof KEY_PROBE_STATUSES)[number];

  // A few words from the provider («401», «insufficient_quota»); never a key or a body.
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

// A key the worker is asked to try: what it needs to send the request the same way a job would.
export class KeyProbeTargetDto {
  id: number;
  provider: string;
  apiKey: string;
  baseUrl: string | null;
  model: string | null;
  route: string;
  authScheme: string;
  extraHeaders: Record<string, string> | null;
  timeoutSec: number | null;
}
