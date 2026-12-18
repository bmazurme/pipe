import {
  BadRequestException,
  Body,
  DefaultValuePipe,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import {
  BoardMetricsService,
  BoardMetricsView,
  MAX_HOURS,
} from '../boards/board-metrics.service';
import { CloudService, CloudView } from '../boards/cloud.service';
import { NasService, NasView } from '../boards/nas.service';
import {
  DrillView,
  RestoreDrillService,
} from '../boards/restore-drill.service';
import { RehearsalService, RehearsalView } from '../boards/rehearsal.service';
import { RouterService, RouterView } from '../boards/router.service';
import { UpsService, UpsView } from '../boards/ups.service';
import { BackupStatus, BackupStatusService } from './backup-status.service';
import {
  CheckGithubConnectionDto,
  SaveGithubConnectionDto,
} from './dto/github-connection.dto';
import {
  GithubConnectionCheck,
  GithubConnectionService,
  GithubConnectionState,
} from './github-connection.service';
import { DeploysService, DeployView } from './deploys.service';
import { NodesService, NodesStatus } from './nodes.service';

// Browser session only, owner-only — infra topology (Swarm nodes) and backup
// health are at least as sensitive as Improve/Worker, which use this same
// guard pair.
@Controller('api/v1/dashboard')
@UseGuards(JwtGuard, OwnerGuard)
export class DashboardController {
  constructor(
    private readonly nodes: NodesService,
    private readonly backups: BackupStatusService,
    private readonly github: GithubConnectionService,
    private readonly deploys: DeploysService,
    private readonly nas: NasService,
    private readonly boardMetrics: BoardMetricsService,
    private readonly ups: UpsService,
    private readonly router: RouterService,
    private readonly cloud: CloudService,
    private readonly drills: RestoreDrillService,
    private readonly rehearsals: RehearsalService,
  ) {}

  @Get('nodes')
  getNodes(): Promise<NodesStatus> {
    return this.nodes.getStatus();
  }

  // The last releases the deploying board reported: went out, rolled back, or never came up, with the PRs in each.
  @Get('deploys')
  getDeploys(): Promise<DeployView[]> {
    return this.deploys.latest();
  }

  // The boards' vital signs: the newest reading with a verdict, and the graph of the last `hours` hours (1–168, default 24).
  @Get('board-metrics')
  getBoardMetrics(
    @CurrentUser() user: { id: number },
    @Query('hours', new DefaultValuePipe(24), ParseIntPipe) hours: number,
  ): Promise<BoardMetricsView[]> {
    if (hours < 1 || hours > MAX_HOURS) {
      throw new BadRequestException(`hours must be between 1 and ${MAX_HOURS}`);
    }

    return this.boardMetrics.summary(user.id, hours);
  }

  // The NAS that keeps the fourth copy of the backups: RAID, disks, the copy's age (infra/nas reports it).
  @Get('nas')
  getNas(@CurrentUser() user: { id: number }): Promise<NasView[]> {
    return this.nas.list(user.id);
  }

  // R7: the monthly restore drill — when the last backup was last actually restored, how long it took, how old the restored copy was.
  @Get('restore-drill')
  getRestoreDrill(@CurrentUser() user: { id: number }): Promise<DrillView> {
    return this.drills.view(user.id);
  }

  // The weekly rehearsal of the move: what the planned switch, red's secrets and the age key said the last time, and how long ago.
  @Get('rehearsal')
  getRehearsal(@CurrentUser() user: { id: number }): Promise<RehearsalView> {
    return this.rehearsals.view(user.id);
  }

  // The cloud VM (the first layer): memory, disk, its services, replica lag, backups (infra/cloudagent reports it).
  @Get('cloud')
  getCloud(@CurrentUser() user: { id: number }): Promise<CloudView[]> {
    return this.cloud.list(user.id);
  }

  // The UPS the boards stand on: status, charge, load, runtime (infra/ups reports it from the board its USB cable is in).
  @Get('ups')
  getUps(@CurrentUser() user: { id: number }): Promise<UpsView[]> {
    return this.ups.list(user.id);
  }

  // The router the home link goes through: WAN, internet, ping, uptime (infra/router reads it over SSH). Read-only; the reboot is a Telegram button.
  @Get('router')
  getRouter(@CurrentUser() user: { id: number }): Promise<RouterView[]> {
    return this.router.list(user.id);
  }

  @Get('backups')
  getBackups(): Promise<BackupStatus> {
    return this.backups.getStatus();
  }

  // How bridge reaches api.github.com: directly or through the stack's VPN client (Improve, CI checks, Lab depend on it).
  @Get('github-connection')
  getGithubConnection(): Promise<GithubConnectionState> {
    return this.github.state();
  }

  @Put('github-connection')
  saveGithubConnection(
    @Body() dto: SaveGithubConnectionDto,
  ): Promise<GithubConnectionState> {
    return this.github.save(dto.enabled, dto.url);
  }

  // Times a call to GitHub directly and through the proxy, so the choice is made on numbers.
  @Post('github-connection/check')
  @HttpCode(HttpStatus.OK)
  checkGithubConnection(
    @Body() dto: CheckGithubConnectionDto,
  ): Promise<GithubConnectionCheck> {
    return this.github.check(dto.url);
  }
}
