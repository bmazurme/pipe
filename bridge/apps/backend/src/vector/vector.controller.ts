import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { JwtGuard } from '../auth/guards/jwt.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import { RequireStepUp } from '../auth/step-up/require-step-up.decorator';
import {
  BacktestReportDto,
  EvidenceViewDto,
  ForgetDto,
  ForgetResultDto,
  SkillLevelDto,
  UpdateVectorSettingsDto,
  UploadResultDto,
  VectorOverviewDto,
} from './dto/vector-overview.dto';
import { UploadError } from './upload-parse';
import { VectorBacktestService } from './vector-backtest.service';
import { VectorDataService } from './vector-data.service';
import { VectorManualService } from './vector-manual.service';
import { VectorOverviewService } from './vector-overview.service';
import { UPLOAD_KINDS, VectorUploadService } from './vector-upload.service';
import {
  VectorUploadMulterExceptionFilter,
  vectorUploadMulterConfig,
} from './vector-upload.multer';
import type { UploadKind } from './upload-parse';

// The Vector page's API (VECTOR-PLAN.md, stage 6). Browser session only (no API-key fallback) and owner-only: this is the most personal data in the system.
// Reading the profile and uploading a CV need only the session; taking the whole thing out, forgetting it and deleting an upload need the second factor too.
@Controller('api/v1/vector')
@UseGuards(JwtGuard, OwnerGuard)
export class VectorController {
  constructor(
    private readonly overview: VectorOverviewService,
    private readonly uploads: VectorUploadService,
    private readonly backtest: VectorBacktestService,
    private readonly data: VectorDataService,
    private readonly manual: VectorManualService,
  ) {}

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  view(): Promise<VectorOverviewDto> {
    return this.overview.overview();
  }

  // The facts behind one skill (the text of an interview answer, a position of a CV): only on request, never inside the overview.
  @Get('skills/:skillId/evidence')
  @Header('Cache-Control', 'no-store')
  async evidence(
    @Param('skillId') skillId: string,
  ): Promise<EvidenceViewDto[]> {
    const rows = await this.overview.evidenceOf(skillId);

    if (!rows) throw new NotFoundException('Unknown skill');

    return rows;
  }

  // The owner's own level for a skill: it outranks the counters and the model until it is cleared.
  @Put('skills/:skillId/level')
  @HttpCode(HttpStatus.NO_CONTENT)
  async setLevel(
    @Param('skillId') skillId: string,
    @Body() dto: SkillLevelDto,
  ): Promise<void> {
    await this.manual.setLevel(skillId, dto);
  }

  @Delete('skills/:skillId/level')
  @HttpCode(HttpStatus.NO_CONTENT)
  async clearLevel(@Param('skillId') skillId: string): Promise<void> {
    if (!(await this.manual.clearLevel(skillId))) {
      throw new NotFoundException('No manual level for that skill');
    }
  }

  // The module's settings (the same ones the /vector_… commands change). Whether new repositories are private is deliberately not here.
  @Patch('settings')
  @HttpCode(HttpStatus.NO_CONTENT)
  async updateSettings(@Body() dto: UpdateVectorSettingsDto): Promise<void> {
    await this.manual.updateSettings(dto);
  }

  @Get('backtest')
  @Header('Cache-Control', 'no-store')
  report(): Promise<BacktestReportDto> {
    return this.backtest.report();
  }

  // A CV (.txt, .md, .html, .docx) or a LinkedIn «Get a copy of your data» export (.zip, or one of its .csv). A new upload of a kind replaces the old one.
  @Post('uploads')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @UseFilters(VectorUploadMulterExceptionFilter)
  @UseInterceptors(FileInterceptor('file', vectorUploadMulterConfig))
  async upload(
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<UploadResultDto> {
    if (!file) throw new BadRequestException('File is required');

    try {
      return await this.uploads.ingest(file.originalname, file.buffer);
    } catch (error) {
      if (error instanceof UploadError) {
        throw new HttpException(error.message, error.status);
      }

      throw error;
    }
  }

  // Deleting what an upload gave is deleting data about the owner: second factor.
  @RequireStepUp()
  @Delete('uploads/:kind')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeUpload(@Param('kind') kind: string): Promise<void> {
    if (!UPLOAD_KINDS.includes(kind as UploadKind)) {
      throw new BadRequestException(
        `kind must be one of: ${UPLOAD_KINDS.join(', ')}`,
      );
    }

    if (!(await this.uploads.remove(kind as UploadKind))) {
      throw new NotFoundException('Nothing was uploaded under that kind');
    }
  }

  // Everything Vector keeps, decrypted, in one file. Declared with the second factor like the Secrets export, and throttled the same way.
  @RequireStepUp()
  @Get('export')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Disposition', 'attachment; filename="vector-export.json"')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  exportAll(): Promise<Record<string, unknown>> {
    return this.data.exportAll();
  }

  // «Forget everything»: a POST with a word in the body, not a bare DELETE, so a stray request or a link cannot do it; the second factor is the real gate.
  @RequireStepUp()
  @Post('forget')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  forget(@Body() dto: ForgetDto): Promise<ForgetResultDto> {
    return this.data.forgetAll(dto.disable ?? true);
  }
}
