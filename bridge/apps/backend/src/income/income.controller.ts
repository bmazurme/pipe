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
  CreateIncomeAssetDto,
  IncomeMarketDto,
  MarketCheckDto,
  IncomeGrantCheckDto,
  IncomeGrantDto,
  IncomeGrantsDto,
  MarkGrantDto,
  DevelopIdeaDto,
  IdeaFeedbackDto,
  IncomeIdeaDto,
  IncomeIdeasDto,
  CreateIncomeNoteDto,
  CreateIncomeTermDto,
  IncomeAssetDto,
  IncomeCheckDto,
  IncomeCheckResultDto,
  IncomeDictionaryEntryDto,
  IncomeImportResultDto,
  IncomeNoteDto,
  IncomeOverviewDto,
  IncomeProfileDto,
  IncomeSettingsDto,
  UpdateIncomeAssetDto,
  UpdateIncomeSettingsDto,
  UpdateIncomeTermDto,
} from './dto/income.dto';
import type { IncomeAsset } from './entities/income-asset.entity';
import type { IncomeGrant } from './entities/income-grant.entity';
import type { IncomeIdea } from './entities/income-idea.entity';
import type { IncomeDictionaryEntry } from './entities/income-dictionary-entry.entity';
import type { IncomeNote } from './entities/income-note.entity';
import type { IncomeSettings } from './entities/income-settings.entity';
import { MODEL_CHOICES } from './income-defaults';
import { IncomeAssetsService } from './income-assets.service';
import { IncomeGrantsService } from './income-grants.service';
import { IncomeMarketService } from './income-market.service';
import { IncomeIdeasService } from './income-ideas.service';
import { IncomeLlmService } from './income-llm.service';
import { IncomeProfileService } from './income-profile.service';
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
  profileText: s.profileText,
  githubLogins: s.githubLogins,
  ideasPerRun: s.ideasPerRun,
});

const termView = (e: IncomeDictionaryEntry): IncomeDictionaryEntryDto => ({
  id: e.id,
  term: e.term,
  placeholder: e.placeholder,
  enabled: e.enabled,
});

const assetView = (a: IncomeAsset): IncomeAssetDto => ({
  id: a.id,
  name: a.name,
  kind: a.kind,
  url: a.url,
  description: a.description,
  status: a.status,
  source: a.source,
});

const ideaView = (i: IncomeIdea): IncomeIdeaDto => ({
  id: i.id,
  title: i.title,
  problem: i.problem,
  audience: i.audience,
  whyOwner: i.whyOwner,
  firstStep: i.firstStep,
  validation: i.validation,
  revenue: i.revenue,
  effortHours: i.effortHours,
  status: i.status,
  feedbackNote: i.feedbackNote,
  parentId: i.parentId,
  iteration: i.iteration,
  model: i.model,
  trigger: i.trigger,
  createdAt: i.createdAt.toISOString(),
});

const grantView = (g: IncomeGrant): IncomeGrantDto => ({
  id: g.id,
  source: g.source,
  title: g.title,
  url: g.url,
  summary: g.summary,
  status: g.status,
  isOpen: g.isOpen,
  deadline: g.deadline,
  seenAt: g.seenAt.toISOString(),
  openedAt: g.openedAt?.toISOString() ?? null,
  mark: g.mark,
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
  constructor(
    private readonly income: IncomeService,
    private readonly profiles: IncomeProfileService,
    private readonly assetsService: IncomeAssetsService,
    private readonly ideasService: IncomeIdeasService,
    private readonly llm: IncomeLlmService,
    private readonly grantsService: IncomeGrantsService,
    private readonly marketService: IncomeMarketService,
  ) {}

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: IncomeOverviewDto })
  async overview(): Promise<IncomeOverviewDto> {
    const [settings, dictionary, notes, assets] = await Promise.all([
      this.income.settings(),
      this.income.dictionary(),
      this.income.notes(),
      this.assetsService.list(),
    ]);

    return {
      settings: settingsView(settings),
      dictionary: dictionary.map(termView),
      notes: notes.map(noteView),
      assets: assets.map(assetView),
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

  // The profile the models will get: the first source of the pool that answered (Vector), the owner's own text and the assets — and the same text
  // after the dictionary, with what would block it. Reading it asks the sources; nothing is sent to a model.
  @Get('profile')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: IncomeProfileDto })
  async profile(): Promise<IncomeProfileDto> {
    const view = await this.profiles.view();

    return {
      usedSource: view.usedSource,
      updatedAt: view.profile?.updatedAt?.toISOString() ?? null,
      skills: view.profile?.skills ?? [],
      directions: view.profile?.directions ?? [],
      sources: view.sources,
      preview: view.preview,
    };
  }

  @Post('assets')
  @ApiOkResponse({ type: IncomeAssetDto })
  async addAsset(@Body() dto: CreateIncomeAssetDto): Promise<IncomeAssetDto> {
    return assetView(await this.assetsService.add(dto));
  }

  @Patch('assets/:id')
  @ApiOkResponse({ type: IncomeAssetDto })
  async updateAsset(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateIncomeAssetDto,
  ): Promise<IncomeAssetDto> {
    return assetView(await this.assetsService.update(id, dto));
  }

  @Delete('assets/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeAsset(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.assetsService.remove(id);
  }

  // Adds the public repositories of the accounts in the settings that are not in the catalog yet. Each account answers on its own.
  @Post('assets/import-github')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: [IncomeImportResultDto] })
  importGithub(): Promise<IncomeImportResultDto[]> {
    return this.assetsService.importGithub();
  }

  // The ideas, whether a model is working on them now, how the last run went and the week's budget of questions.
  @Get('ideas')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: IncomeIdeasDto })
  async ideas(): Promise<IncomeIdeasDto> {
    const [ideas, state, budget] = await Promise.all([
      this.ideasService.list(),
      this.ideasService.state(),
      this.llm.budget(),
    ]);

    return {
      ideas: ideas.map(ideaView),
      running: state.running,
      lastAt: state.lastAt?.toISOString() ?? null,
      lastStatus: state.lastStatus,
      budget,
    };
  }

  // «Придумать сейчас»: starts in the background (a model may take minutes) and answers at once; the page polls GET ideas. 409 while one runs.
  @Post('ideas/generate')
  @HttpCode(HttpStatus.ACCEPTED)
  generateIdeas(): void {
    this.ideasService.startManual();
  }

  // 👍 / 👎 / hidden / back to new, with the owner's word why (it goes into the next question).
  @Patch('ideas/:id')
  @ApiOkResponse({ type: IncomeIdeaDto })
  async ideaFeedback(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: IdeaFeedbackDto,
  ): Promise<IncomeIdeaDto> {
    return ideaView(await this.ideasService.feedback(id, dto.status, dto.note));
  }

  // «Развить»: the next, more concrete version of one idea, in the background.
  @Post('ideas/:id/develop')
  @HttpCode(HttpStatus.ACCEPTED)
  async developIdea(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DevelopIdeaDto,
  ): Promise<void> {
    await this.ideasService.develop(id, dto.note ?? null);
  }

  // Grant calls as the sources show them, and the state of each source. Collected only — the owner decides.
  @Get('grants')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: IncomeGrantsDto })
  async grants(): Promise<IncomeGrantsDto> {
    const [grants, sources] = await Promise.all([
      this.grantsService.list(),
      this.grantsService.sourceViews(),
    ]);

    return {
      grants: grants.map(grantView),
      sources: sources.map((s) => ({
        ...s,
        lastAttemptAt: s.lastAttemptAt?.toISOString() ?? null,
        lastOkAt: s.lastOkAt?.toISOString() ?? null,
      })),
    };
  }

  // «Проверить сейчас»: reads every source (a few pages, under a minute) and says how each went.
  @Post('grants/check')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: [IncomeGrantCheckDto] })
  checkGrants(): Promise<IncomeGrantCheckDto[]> {
    return this.grantsService.check();
  }

  // The owner's mark: «Интересно» (reminders before the deadline), hidden, or back to new.
  @Patch('grants/:id')
  @ApiOkResponse({ type: IncomeGrantDto })
  async markGrant(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MarkGrantDto,
  ): Promise<IncomeGrantDto> {
    return grantView(await this.grantsService.mark(id, dto.mark));
  }

  // Where the market goes: shares of the vocabulary's terms among the postings of the last 4 weeks against the 4 before, and each board's state.
  @Get('market')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: IncomeMarketDto })
  async market(): Promise<IncomeMarketDto> {
    const [trends, sources] = await Promise.all([
      this.marketService.trends(),
      this.marketService.sourceViews(),
    ]);

    return {
      ...trends,
      sources: sources.map((s) => ({
        ...s,
        lastOkAt: s.lastOkAt?.toISOString() ?? null,
      })),
    };
  }

  // «Прочитать сейчас»: reads every board once (each answers on its own).
  @Post('market/check')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: [MarketCheckDto] })
  checkMarket(): Promise<MarketCheckDto[]> {
    return this.marketService.check();
  }
}
