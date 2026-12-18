import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { LoopModule } from '../loop/loop.module';
import { TelegramModule } from '../telegram/telegram.module';
import { VectorSettings } from './entities/vector-settings.entity';
import { VectorService } from './vector.service';

// The owner's skills profile, directions and sprints (VECTOR-PLAN.md). Stage 0: settings, the skills list, /vector… commands. No HTTP endpoints yet.
@Module({
  imports: [
    TypeOrmModule.forFeature([VectorSettings]),
    TelegramModule,
    LoopModule,
  ],
  providers: [VectorService],
  exports: [VectorService],
})
export class VectorModule {}
