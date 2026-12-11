import { ApiProperty } from '@nestjs/swagger';

// The links a stack's vpn-client runs with: what the VPN page says right now. Secrets (the links carry the server's keys) — only the
// boards-only key of a board's own agent gets them, over TLS, and they are never logged.
export class VpnPoolResponseDto {
  @ApiProperty({
    type: [String],
    description:
      'vless:// links of the active connection (a subscription is already expanded), at most MAX_POOL_LINKS',
  })
  links: string[];

  @ApiProperty({
    type: [String],
    description:
      'links of the connections marked «Резерв» that are not already in `links` — a client uses them only when `links` is empty',
  })
  standby: string[];
}
