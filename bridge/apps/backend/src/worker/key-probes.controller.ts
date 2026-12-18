import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { MachineOnly } from '../auth/decorators/machine-only.decorator';
import { WorkerKeyAllowed } from '../auth/decorators/worker-key-allowed.decorator';
import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { KeyProbeResultDto } from './dto/key-probe.dto';
import { ProviderCredentialsService } from './provider-credentials.service';

// A worker's report of what a stored provider key did when it was tried (provider-key-probe.ts): its worker key only. A few reports a day are normal.
@Controller('api/v1/worker/key-probes')
@UseGuards(JwtOrApiKeyGuard)
@MachineOnly()
@WorkerKeyAllowed()
export class KeyProbesController {
  constructor(private readonly keys: ProviderCredentialsService) {}

  @Post(':id')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.NO_CONTENT)
  async report(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: KeyProbeResultDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.keys.recordProbe(id, user.id, dto);
  }
}
