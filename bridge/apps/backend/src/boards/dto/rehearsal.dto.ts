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

import { HOST_PATTERN } from './boards.dto';

export class RehearsalCheckDto {
  @IsString()
  @Matches(/^[a-z][a-z0-9-]{0,39}$/)
  name: string;

  @IsBoolean()
  ok: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  detail?: string | null;
}

// What infra/failover/rehearse.sh posts when a rehearsal ends — a refused one too (`ok: false` and the reasons in `checks`): «the move would be refused» is exactly the news.
export class RehearsalReportDto {
  // Where the rehearsal ran (the owner's workstation), not which site leads.
  @IsString()
  @Matches(HOST_PATTERN)
  host: string;

  @IsBoolean()
  ok: boolean;

  @IsString()
  @IsIn(['pi', 'vm'])
  leader: string;

  @IsString()
  @IsIn(['to-vm', 'to-pi'])
  direction: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(86_400)
  seconds?: number | null;

  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => RehearsalCheckDto)
  checks: RehearsalCheckDto[];
}
