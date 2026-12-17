import { Controller, Get, UseGuards } from '@nestjs/common';

import { JwtGuard } from '../auth/guards/jwt.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import { PoolAuditService, type PoolsView } from './pool-audit.service';

// Browser session only, owner-only — like the rest of the infra picture on the Dashboard: it names every provider, token and site by its label.
@Controller('api/v1/dashboard/pools')
@UseGuards(JwtGuard, OwnerGuard)
export class PoolsController {
  constructor(private readonly audit: PoolAuditService) {}

  // Every pool bridge knows about, with how many members can take work now (the owner's first standing requirement: at least two).
  @Get()
  view(): Promise<PoolsView> {
    return this.audit.view();
  }
}
