import { existsSync, readFileSync } from 'fs';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { ConfigService } from '@nestjs/config';

import {
  BUNDLED_SITES,
  PromoSitesService,
  SITES_ROOT,
} from './promo-sites.service';
import { readBundle } from './site-sync';

describe('PromoSitesService', () => {
  let volume: string;

  beforeEach(async () => {
    volume = await mkdtemp(join(tmpdir(), 'sites-volume-'));
  });

  afterEach(async () => {
    await rm(volume, { recursive: true, force: true });
  });

  const service = (dir: string | undefined) =>
    new PromoSitesService({
      get: (key: string) => (key === 'LANDING_DIR' ? dir : undefined),
    } as unknown as ConfigService);

  it('puts every bundled site into the volume at start', async () => {
    await service(volume).onModuleInit();

    for (const name of BUNDLED_SITES) {
      expect(existsSync(join(volume, 'sites', name, 'index.html'))).toBe(true);
    }
  });

  it('does nothing without LANDING_DIR (a dev machine)', async () => {
    await expect(service(undefined).onModuleInit()).resolves.toBeUndefined();
  });

  it('never keeps bridge from starting: an unusable volume is a warning, not an error', async () => {
    // A path *inside a regular file* cannot be created on any system (ENOTDIR), at once.
    const file = join(volume, 'not-a-directory');

    await writeFile(file, 'x');

    await expect(
      service(join(file, 'landing')).onModuleInit(),
    ).resolves.toBeUndefined();
  });
});

describe('the bundled home-lab landing', () => {
  const dir = join(SITES_ROOT, 'home-lab');

  it('has a page and every local file the page references', async () => {
    const { files } = await readBundle(dir);
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    const refs = [...html.matchAll(/(?:src|href|poster)="([^"#:]+)"/g)].map(
      (match) => match[1],
    );
    const have = new Set(files.map((file) => file.path));

    expect(have.has('index.html')).toBe(true);
    expect(refs.length).toBeGreaterThan(0);

    for (const ref of refs) expect(have.has(ref)).toBe(true);
  });

  it('has every font file that fonts.css loads', async () => {
    const { files } = await readBundle(dir);
    const have = new Set(files.map((file) => file.path));
    const css = readFileSync(join(dir, 'fonts', 'fonts.css'), 'utf8');
    const urls = [...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map(
      (match) => match[1],
    );

    expect(urls.length).toBeGreaterThan(0);

    for (const url of urls) expect(have.has(`fonts/${url}`)).toBe(true);
  });

  it('carries nothing but the page, its icons, images and fonts (no start script, no notes)', async () => {
    const { files } = await readBundle(dir);
    const icons = ['favicon.svg', 'favicon-32.png', 'apple-touch-icon.png'];

    expect(
      files
        .map((file) => file.path)
        .filter(
          (path) => !path.startsWith('img/') && !path.startsWith('fonts/'),
        )
        .sort(),
    ).toEqual(['index.html', ...icons].sort());
  });
});
