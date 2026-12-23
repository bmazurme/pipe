import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { WORKER_CAPABILITIES, type WorkerCapability } from '../capabilities';
import { JobModel } from '../entities/job.entity';
import { MaxFutureDate, MinFutureDate } from './not-before.validators';

export class CreateJobDto {
  @IsInt()
  sourceFileId: number;

  @IsEnum(JobModel)
  model: JobModel;

  @IsOptional()
  @IsInt()
  claudeCredentialId?: number;

  // gpt/deepseek/qwen: which stored API key to run with; absent = the account's first one for that provider.
  @IsOptional()
  @IsInt()
  providerCredentialId?: number;

  // Pin the job to one worker; absent = any free worker that can run the model.
  @IsOptional()
  @IsInt()
  targetWorkerId?: number;

  // Only a worker with this capability may take the job (e.g. 'fusion'); absent = any worker.
  @IsOptional()
  @IsIn(WORKER_CAPABILITIES)
  requiredCapability?: WorkerCapability;

  // A saved context (ContextModule) to attach; absent = run with none.
  @IsOptional()
  @IsInt()
  contextId?: number;

  // Mix in the outcomes of earlier runs of this same task. Independent of contextId:
  // either, both or neither. Off by default.
  @IsOptional()
  @IsBoolean()
  includeHistory?: boolean;

  // Do not start the job before this time (a future moment, at most 7 days ahead); absent = as soon as a worker is free.
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  @MinFutureDate()
  @MaxFutureDate(7 * 24 * 60 * 60 * 1000)
  notBefore?: Date;

  // The run's time limit in seconds (5 min to 4 h); absent = the worker's own job timeout applies.
  @IsOptional()
  @IsInt()
  @Min(300)
  @Max(14400)
  timeoutSec?: number;

  // Check the result with a SECOND model (not the one that does the task): after the main model finished, the same worker has the reviewer read the
  // result; if it asks for changes the main model redoes the work, up to reviewMaxRounds times. Absent = no check, the job runs as before.
  @IsOptional()
  @IsEnum(JobModel)
  reviewModel?: JobModel;

  // The stored key the reviewer runs with ('custom' needs one); absent = the account's first key for its provider.
  @IsOptional()
  @IsInt()
  reviewProviderCredentialId?: number;

  // How many times the main model may redo the work after remarks (0 = a verdict only, no redo; 1–3); absent = 1.
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  reviewMaxRounds?: number;

  // Spare models, in order: when the job fails because its provider refused or ran out (a limit, no credit, a rejected key), the next one takes
  // the task over as a new job carrying the rest of the chain. Up to 3, named models only (not «custom»), none repeated. Absent = no fallback.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsEnum(JobModel, { each: true })
  fallbackModels?: JobModel[];

  // Send a Telegram message when the job ends. Off by default.
  @IsOptional()
  @IsBoolean()
  notifyOnFinish?: boolean;

  // Encrypt the result parcel for the owner: an RSA public key (PEM). Absent = the result is stored unencrypted.
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  @Matches(/-----BEGIN [A-Z ]*PUBLIC KEY-----/, {
    message: 'resultPublicKey must be a PEM public key',
  })
  resultPublicKey?: string;
}
