import { ApiProperty } from '@nestjs/swagger';

// What bridge says about signing reports releases — nothing secret: key ids are the first 8 hex characters of sha256 over a PUBLIC key.
export class ReportsReleaseSigningStatusDto {
  @ApiProperty({
    description:
      'Releases are signed: at least one readable key is configured (REPORTS_RELEASE_SIGNING_KEYS)',
  })
  enabled!: boolean;

  @ApiProperty({
    type: [String],
    description:
      'Ids of the keys that sign every release — compare them with the ones in reports/packages/server/src/updates/trusted-keys.ts',
  })
  keyIds!: string[];

  @ApiProperty({
    description:
      'How many configured entries could not be read (the key itself is never shown)',
  })
  invalid!: number;
}
