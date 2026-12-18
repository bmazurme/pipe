import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';

import { BoardAgentKeyAllowed } from '../auth/decorators/board-agent-key-allowed.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import { NotifyService } from '../telegram/notify.service';
import { BoardsService } from './boards.service';
import {
  BoardAlertDto,
  BoardReportDto,
  HOST_PATTERN,
  SaveAutoUpdateDto,
  UpdateResultDto,
} from './dto/boards.dto';
import { BoardMetricsDto } from './dto/board-metrics.dto';
import { NasReportDto } from './dto/nas.dto';
import { RehearsalReportDto } from './dto/rehearsal.dto';
import { RestoreDrillReportDto } from './dto/restore-drill.dto';
import { CloudReportDto } from './dto/cloud.dto';
import { UpsReportDto } from './dto/ups.dto';
import { RouterRebootResultDto, RouterReportDto } from './dto/router.dto';
import { BoardMetricsService } from './board-metrics.service';
import { NasService } from './nas.service';
import { RehearsalService } from './rehearsal.service';
import { RestoreDrillService } from './restore-drill.service';
import { CloudService } from './cloud.service';
import { UpsService } from './ups.service';
import { RouterService } from './router.service';
import { DriftService } from './drift.service';
import { WorkerAutoUpdateService } from './worker-auto-update.service';
import type { DriftView } from './drift';

// What a board's own agent calls (infra/boardagent): a personal API key of the OWNER, like the other machine clients. A key of any other
// account is refused — the boards are the owner's.
@Controller('api/v1/boards/agent')
@UseGuards(JwtOrApiKeyGuard, OwnerGuard)
@BoardAgentKeyAllowed()
export class BoardsAgentController {
  constructor(
    private readonly boards: BoardsService,
    private readonly nas: NasService,
    private readonly metrics: BoardMetricsService,
    private readonly ups: UpsService,
    private readonly router: RouterService,
    private readonly cloud: CloudService,
    private readonly drills: RestoreDrillService,
    private readonly rehearsals: RehearsalService,
    @Optional() private readonly notify?: NotifyService,
  ) {}

  // A board's own alert (infra/notify's notify-telegram), relayed: Telegram is blocked at home and the boards' direct way out is one VPN proxy; bridge has its
  // own way to Telegram, its quiet hours, deduplication and outbox. delivered = sent now, or held by bridge for the end of the quiet hours.
  @Post('alert')
  @HttpCode(HttpStatus.OK)
  async alert(@Body() dto: BoardAlertDto): Promise<{ delivered: boolean }> {
    if (!this.notify) return { delivered: false };

    const delivered = await this.notify.send(
      `📟 ${dto.host}: ${dto.text.trim()}`,
      {
        urgent: dto.urgent === true,
      },
    );

    return { delivered };
  }

  // The board's vital signs, every ~2 minutes (infra/boardagent, with the run that also asks for decisions).
  @Post('metrics')
  @HttpCode(HttpStatus.NO_CONTENT)
  async boardMetrics(
    @Body() dto: BoardMetricsDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.metrics.record(user.id, dto);
  }

  // What a NAS reports about itself (infra/nas/report.sh), with the same boards-only key.
  @Post('nas')
  @HttpCode(HttpStatus.NO_CONTENT)
  async nasReport(
    @Body() dto: NasReportDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.nas.record(user.id, dto);
  }

  // How a restore drill went (infra/backup/restore-drill.sh), with the same boards-only key. A failed one is reported too.
  @Post('restore-drill')
  @HttpCode(HttpStatus.NO_CONTENT)
  async restoreDrill(
    @Body() dto: RestoreDrillReportDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.drills.record(user.id, dto);
  }

  // How the weekly rehearsal of the move went (infra/failover/rehearse.sh), with the same boards-only key. A refused one is reported too.
  @Post('rehearsal')
  @HttpCode(HttpStatus.NO_CONTENT)
  async rehearsal(
    @Body() dto: RehearsalReportDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.rehearsals.record(user.id, dto);
  }

  // What the cloud VM reports about itself and its services (infra/cloudagent/report.sh), with the same boards-only key.
  @Post('cloud')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cloudReport(
    @Body() dto: CloudReportDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.cloud.record(user.id, dto);
  }

  // What the board with the UPS's USB cable reports about the UPS (infra/ups/report.sh), with the same boards-only key.
  @Post('ups')
  @HttpCode(HttpStatus.NO_CONTENT)
  async upsReport(
    @Body() dto: UpsReportDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.ups.record(user.id, dto);
  }

  // The agent's account of the router (infra/router, every minute). The answer carries the reboot the owner asked for in Telegram, if one waits.
  @Post('router')
  @HttpCode(HttpStatus.OK)
  routerReport(
    @Body() dto: RouterReportDto,
    @CurrentUser() user: { id: number },
  ): Promise<{ rebootRequestId: number | null }> {
    return this.router.record(user.id, dto);
  }

  // How a reboot the agent took went (it waits for the router to come back first).
  @Post('router/reboots/:id/result')
  @HttpCode(HttpStatus.NO_CONTENT)
  async routerRebootResult(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RouterRebootResultDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.router.finish(user.id, id, dto);
  }

  @Post('report')
  @HttpCode(HttpStatus.NO_CONTENT)
  async report(
    @Body() dto: BoardReportDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.boards.recordReport(user.id, dto);
  }

  // The decision waiting for this board: what to install, from which commit. 204 when there is none.
  @Get('pending')
  async pending(
    @Query('host') host: string,
    @CurrentUser() user: { id: number },
  ) {
    if (!HOST_PATTERN.test(host ?? '')) {
      return { update: null, workerUpdate: null };
    }

    const update = await this.boards.pendingFor(user.id, host);
    const workerUpdate = await this.boards.workerPendingFor(user.id, host);

    return {
      update: update
        ? { id: update.id, sha: update.sha, repoPaths: update.repoPaths }
        : null,
      // Update the worker container(s) on this board; the agent works out the rest itself.
      workerUpdate: workerUpdate ? { id: workerUpdate.id } : null,
    };
  }

  @Post('updates/:id/result')
  @HttpCode(HttpStatus.NO_CONTENT)
  async result(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateResultDto,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.boards.recordResult(user.id, id, dto.ok, dto.message);
  }
}

// The page «Платы»: the browser session of the owner.
@Controller('api/v1/boards')
@UseGuards(JwtGuard, OwnerGuard)
export class BoardsController {
  constructor(
    private readonly boards: BoardsService,
    private readonly drift: DriftService,
    private readonly autoUpdate: WorkerAutoUpdateService,
  ) {}

  @Get()
  list(@CurrentUser() user: { id: number }) {
    return this.boards.list(user.id);
  }

  // R1: what has drifted or is failing quietly — worker containers that restart, images that are not `stable`, workers on an old version,
  // updates that failed. The Dashboard shows it; the same list goes to Telegram once a day.
  @Get('drift')
  driftView(@CurrentUser() user: { id: number }): Promise<DriftView> {
    return this.drift.view(user.id);
  }

  // R2: whether bridge updates the workers on the boards by itself (off until the owner switches it on) and the daily window it may.
  @Get('auto-update')
  autoUpdateView(@CurrentUser() user: { id: number }) {
    return this.autoUpdate.view(user.id);
  }

  @Put('auto-update')
  async saveAutoUpdate(
    @Body() dto: SaveAutoUpdateDto,
    @CurrentUser() user: { id: number },
  ) {
    const problem = await this.autoUpdate.save(user.id, dto);

    if (problem) throw new BadRequestException(problem);

    return this.autoUpdate.view(user.id);
  }

  @Post(':host/updates')
  async update(
    @Param('host') host: string,
    @CurrentUser() user: { id: number },
  ) {
    const update = await this.boards.requestUpdate(user.id, host, 'ui');

    return {
      id: update.id,
      sha: update.sha,
      repoPaths: update.repoPaths,
      status: update.status,
    };
  }

  // «Обновить worker»: the agent on the board pulls the worker image and recreates its worker container(s).
  @Post(':host/worker-update')
  async workerUpdate(
    @Param('host') host: string,
    @CurrentUser() user: { id: number },
  ) {
    const update = await this.boards.requestWorkerUpdate(user.id, host, 'ui');

    return { id: update.id, status: update.status };
  }

  @Post(':host/worker-update/cancel')
  async cancelWorkerUpdate(
    @Param('host') host: string,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.boards.cancelPending(user.id, host, 'worker');
  }

  @Post(':host/updates/cancel')
  async cancel(
    @Param('host') host: string,
    @CurrentUser() user: { id: number },
  ): Promise<void> {
    await this.boards.cancelPending(user.id, host);
  }
}
