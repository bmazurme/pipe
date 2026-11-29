import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

import { JwtGuard } from '../auth/guards/jwt.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import { SecurityEventsService } from './security-events.service';
import { SECURITY_KINDS, type SecurityKind } from './security-rules';

export class SecurityQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;

  @IsOptional()
  @IsIn(SECURITY_KINDS as unknown as string[])
  kind?: SecurityKind;

  @IsOptional()
  @IsIn(['info', 'notice', 'alert'])
  severity?: 'info' | 'notice' | 'alert';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

// Browser session only, owner only — and no machine-auth route: this is the trail that says who used the machine keys.
@Controller('api/v1/security')
@UseGuards(JwtGuard, OwnerGuard)
export class SecurityController {
  constructor(private readonly events: SecurityEventsService) {}

  @Get('events')
  list(@Query() query: SecurityQueryDto) {
    return this.events.list(query);
  }

  @Get('summary')
  summary(@Query() query: SecurityQueryDto) {
    return this.events.summary(query.days ?? 30);
  }
}
