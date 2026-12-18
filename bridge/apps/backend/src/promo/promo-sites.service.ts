import { join, resolve } from 'path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { syncSite } from './site-sync';

// The landing pages that ship with the release (promo/sites/<name> → the `landing_site` volume → Caddy). At start the bundled version is put into the
// volume; best effort, like the proto-450 landing's own check: a problem with the volume never keeps bridge itself from starting. Without LANDING_DIR (a dev
// machine) there is no volume and nothing happens.
export const SITES_ROOT = resolve(join(__dirname, 'sites'));
export const BUNDLED_SITES = ['home-lab'] as const;

@Injectable()
export class PromoSitesService implements OnModuleInit {
  private readonly logger = new Logger(PromoSitesService.name);

  constructor(private readonly config: ConfigService) {}

  async onModuleInit(): Promise<void> {
    await this.syncAll();
  }

  async syncAll(): Promise<void> {
    const root = this.config.get<string>('LANDING_DIR');

    if (!root) return;

    for (const name of BUNDLED_SITES) {
      try {
        const result = await syncSite(root, name, join(SITES_ROOT, name));

        if (result.status === 'updated') {
          this.logger.log(
            `Landing ${name}: version ${result.version} (${result.files} files) is live in the volume`,
          );
        } else if (result.status === 'empty') {
          this.logger.warn(
            `Landing ${name}: the bundle has no index.html, nothing was published`,
          );
        }
      } catch (error) {
        this.logger.warn(
          `Landing ${name} could not be published: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}
