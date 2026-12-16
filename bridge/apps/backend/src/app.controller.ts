import { Controller, Get, HttpStatus, Optional, Res } from '@nestjs/common';
import { Response } from 'express';

import { AppService } from './app.service';
import { ExternalHeartbeatService } from './external-heartbeat/external-heartbeat.service';
import { LeaderService } from './leader/leader.service';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    @Optional() private readonly heartbeat?: ExternalHeartbeatService,
    @Optional() private readonly leader?: LeaderService,
  ) {}

  @Get()
  getHealth(): string {
    return this.appService.getHealth();
  }

  // Readiness, not just liveness — see AppService.getHealthStatus. A 503
  // here is what a Swarm healthcheck (and a manual curl) can actually act
  // on; a 200 from the plain GET / above says nothing about Postgres.
  @Get('api/v1/health')
  async getHealthStatus(@Res({ passthrough: true }) res: Response) {
    const health = await this.appService.getHealthStatus();

    res.status(
      health.status === 'ok' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE,
    );
    // R9: whether the dead man's hand (the heartbeat to the external watcher) is set up and getting through — only a yes/no and times, never the address.
    return this.heartbeat
      ? { ...health, externalHeartbeat: this.heartbeat.status() }
      : health;
  }

  // R8: who is the leader. 200 while this site acts, 503 once another site holds a higher epoch (with LEADER_ENFORCE on). The watchers and the
  // switch-over script read it; the Swarm healthcheck does not (a replaced site must not be restarted in a loop).
  @Get('api/v1/health/leader')
  getLeader(@Res({ passthrough: true }) res: Response) {
    const status = this.leader?.status();

    if (status && !status.leader) res.status(HttpStatus.SERVICE_UNAVAILABLE);

    return (
      status ?? {
        site: 'single',
        epoch: 0,
        enforce: false,
        leader: true,
        superseded: false,
        record: null,
        checkedAt: null,
        unreadable: false,
      }
    );
  }
}
