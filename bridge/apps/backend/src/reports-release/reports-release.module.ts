import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { LoopModule } from '../loop/loop.module';
import { TelegramModule } from '../telegram/telegram.module';
import { ReminderMarker } from './entities/reminder-marker.entity';
import { ReportsReleaseController } from './reports-release.controller';
import { ReportsReleaseKeyReminderService } from './reports-release-key-reminder.service';
import { ReportsReleaseSigningController } from './reports-release-signing.controller';
import { ReportsReleaseService } from './reports-release.service';

@Module({
  imports: [
    AuthModule,
    LoopModule,
    TelegramModule,
    TypeOrmModule.forFeature([ReminderMarker]),
  ],
  controllers: [ReportsReleaseController, ReportsReleaseSigningController],
  providers: [ReportsReleaseService, ReportsReleaseKeyReminderService],
})
export class ReportsReleaseModule {}
