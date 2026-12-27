import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { IncomeDictionaryEntry } from './entities/income-dictionary-entry.entity';
import { IncomeNote } from './entities/income-note.entity';
import { IncomeSettings } from './entities/income-settings.entity';
import { IncomeController } from './income.controller';
import { IncomeService } from './income.service';

// Income (INCOME-PLAN.md): ways to earn that fit the owner's profile — startup ideas and selling what he already has first, market dynamics and grants
// as data. A satellite: it imports only the core, and no module imports it. Stage 1: settings, the module's own dictionary (everything sent to a model
// is anonymised by it), the owner's notes (the module's context) and the page. No model is asked yet.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      IncomeSettings,
      IncomeDictionaryEntry,
      IncomeNote,
    ]),
    AuthModule,
  ],
  controllers: [IncomeController],
  providers: [IncomeService],
})
export class IncomeModule {}
