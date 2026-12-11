import { Controller, Get, NotFoundException, UseGuards } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';

import { BoardAgentKeyAllowed } from '../auth/decorators/board-agent-key-allowed.decorator';
import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import { VpnPoolResponseDto } from './dto/vpn-pool-response.dto';
import { VpnLinkResolver } from './vpn-link-resolver.service';
import { VpnConnectionsService } from './vpn-connections.service';

// What infra/vpn-sync calls on a board: the owner's boards-only key, like the other agents. A stack's vpn-client holds a copy of the VPN page's
// links in its Xray config; this is how that copy follows the page (add or delete a link there — the next pass of the sync rebuilds the config)
// instead of being pasted onto a node by hand. A route that hands out credentials: the key is a machine key (no step-up to ask for), the same trust
// as a worker key, which already receives these links with its settings.
@Controller('api/v1/boards/agent')
@UseGuards(JwtOrApiKeyGuard, OwnerGuard)
@BoardAgentKeyAllowed()
export class VpnAgentController {
  constructor(
    private readonly connections: VpnConnectionsService,
    private readonly resolver: VpnLinkResolver,
  ) {}

  @Get('vpn-pool')
  @ApiOkResponse({ type: VpnPoolResponseDto })
  async pool(): Promise<VpnPoolResponseDto> {
    // No active connection is an answer the sync must tell apart from «bridge is down»: it keeps its current config and says so.
    let active;

    try {
      active = await this.connections.getActive();
    } catch (error) {
      if (error instanceof NotFoundException) {
        return { links: [], standby: await this.resolver.resolveStandby([]) };
      }

      throw error;
    }

    const links = await this.resolver.resolveMany(active.id);

    return { links, standby: await this.resolver.resolveStandby(links) };
  }
}
