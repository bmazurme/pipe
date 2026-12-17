import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';

import { ReportsReleaseSigningStatusDto } from './dto/reports-release-signing-status.dto';
import { ReportsReleaseService } from './reports-release.service';

// Whether this bridge signs reports releases and with which keys — answerable WITHOUT the owner's API key, so «is signing on» can be
// checked from anywhere (a curl, a monitor, the owner's phone). Deliberately a separate controller from the owner-guarded one: it shows
// only key ids (hashes of public keys) and counts, never a key or a signature; the global rate limit applies.
@Controller('api/v1/reports-release')
export class ReportsReleaseSigningController {
  constructor(private readonly reportsReleaseService: ReportsReleaseService) {}

  @Get('signing')
  @ApiOkResponse({ type: ReportsReleaseSigningStatusDto })
  signing(): ReportsReleaseSigningStatusDto {
    return this.reportsReleaseService.getSigningStatus();
  }
}
