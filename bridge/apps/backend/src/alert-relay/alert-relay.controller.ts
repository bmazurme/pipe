import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';

import { BoardAgentKeyAllowed } from '../auth/decorators/board-agent-key-allowed.decorator';
import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import { NotifyService } from '../telegram/notify.service';
import { BoardAlertDto } from './dto/board-alert.dto';

// The relay of infrastructure alerts: every `notify-telegram` on the boards and on the cloud VM (auto-deploy, backups, diskguard, the worker update…)
// posts here — Telegram is blocked at home and the boards' direct way out is one VPN proxy, while bridge has its own way to Telegram, its quiet hours,
// deduplication and outbox. It lives in the CORE (CORE-SPLIT decision D4), not in `boards` where it was: if the satellites go down, the alarms
// about it — and every other infrastructure alarm — must still get through. The route is the same, so nothing on the machines changes.
// Same guard as the rest of the board agent's routes: the owner's (boards-only) key.
@Controller('api/v1/boards/agent')
@UseGuards(JwtOrApiKeyGuard, OwnerGuard)
@BoardAgentKeyAllowed()
export class AlertRelayController {
  constructor(private readonly notify: NotifyService) {}

  // delivered = sent now, or held by bridge for the end of the quiet hours.
  @Post('alert')
  @HttpCode(HttpStatus.OK)
  async alert(@Body() dto: BoardAlertDto): Promise<{ delivered: boolean }> {
    const delivered = await this.notify.send(
      `📟 ${dto.host}: ${dto.text.trim()}`,
      {
        urgent: dto.urgent === true,
      },
    );

    return { delivered };
  }
}
