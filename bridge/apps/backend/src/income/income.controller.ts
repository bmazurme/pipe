import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { JwtGuard } from '../auth/guards/jwt.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import {
  CreateIncomeNoteDto,
  CreateIncomeTermDto,
  IncomeCheckDto,
  IncomeCheckResultDto,
  IncomeDictionaryEntryDto,
  IncomeNoteDto,
  IncomeOverviewDto,
  IncomeSettingsDto,
  UpdateIncomeSettingsDto,
  UpdateIncomeTermDto,
} from './dto/income.dto';
import type { IncomeDictionaryEntry } from './entities/income-dictionary-entry.entity';
import type { IncomeNote } from './entities/income-note.entity';
import type { IncomeSettings } from './entities/income-settings.entity';
import { MODEL_CHOICES } from './income-defaults';
import { IncomeService } from './income.service';

const settingsView = (s: IncomeSettings): IncomeSettingsDto => ({
  enabled: s.enabled,
  hoursPerWeek: s.hoursPerWeek,
  minHourlyRate: s.minHourlyRate,
  minProjectBudget: s.minProjectBudget,
  remote: s.remote,
  models: s.models,
  weeklyLlmLimit: s.weeklyLlmLimit,
  digestHour: s.digestHour,
  digestSize: s.digestSize,
  ideasWeekday: s.ideasWeekday,
  timezone: s.timezone,
});

const termView = (e: IncomeDictionaryEntry): IncomeDictionaryEntryDto => ({
  id: e.id,
  term: e.term,
  placeholder: e.placeholder,
  enabled: e.enabled,
});

const noteView = (n: IncomeNote): IncomeNoteDto => ({
  id: n.id,
  text: n.text,
  source: n.source,
  createdAt: n.createdAt.toISOString(),
});

// The Income page's API (INCOME-PLAN.md, stage 1). Browser session only and owner-only, like Vector: the dictionary holds the owner's real names.
@ApiTags('Income')
@Controller('api/v1/income')
@UseGuards(JwtGuard, OwnerGuard)
export class IncomeController {
  constructor(private readonly income: IncomeService) {}

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: IncomeOverviewDto })
  async overview(): Promise<IncomeOverviewDto> {
    const [settings, dictionary, notes] = await Promise.all([
      this.income.settings(),
      this.income.dictionary(),
      this.income.notes(),
    ]);

    return {
      settings: settingsView(settings),
      dictionary: dictionary.map(termView),
      notes: notes.map(noteView),
      modelChoices: MODEL_CHOICES,
    };
  }

  @Patch('settings')
  @ApiOkResponse({ type: IncomeSettingsDto })
  async updateSettings(
    @Body() dto: UpdateIncomeSettingsDto,
  ): Promise<IncomeSettingsDto> {
    return settingsView(await this.income.updateSettings(dto));
  }

  @Post('dictionary')
  @ApiOkResponse({ type: IncomeDictionaryEntryDto })
  async addTerm(
    @Body() dto: CreateIncomeTermDto,
  ): Promise<IncomeDictionaryEntryDto> {
    return termView(await this.income.addTerm(dto));
  }

  @Patch('dictionary/:id')
  @ApiOkResponse({ type: IncomeDictionaryEntryDto })
  async updateTerm(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateIncomeTermDto,
  ): Promise<IncomeDictionaryEntryDto> {
    return termView(await this.income.updateTerm(id, dto));
  }

  @Delete('dictionary/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeTerm(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.income.removeTerm(id);
  }

  @Post('notes')
  @ApiOkResponse({ type: IncomeNoteDto })
  async addNote(@Body() dto: CreateIncomeNoteDto): Promise<IncomeNoteDto> {
    return noteView(await this.income.addNote(dto.text));
  }

  @Delete('notes/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeNote(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.income.removeNote(id);
  }

  // What a model would see of a text: replaced words and what would block sending. Nothing is sent anywhere.
  @Post('check')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: IncomeCheckResultDto })
  check(@Body() dto: IncomeCheckDto): Promise<IncomeCheckResultDto> {
    return this.income.check(dto.text);
  }
}
