import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { TelegramModule } from '../telegram/telegram.module';
import { AlertRelayController } from './alert-relay.controller';

// A module of its own, not part of `telegram`: AuthModule already imports TelegramModule, so the guard cannot be wired from inside it.
@Module({
  imports: [AuthModule, TelegramModule],
  controllers: [AlertRelayController],
})
export class AlertRelayModule {}
