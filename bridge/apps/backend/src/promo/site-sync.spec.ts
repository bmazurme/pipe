import { existsSync, lstatSync, readFileSync, readlinkSync } from 'fs';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { SITE_EXTENSIONS, readBundle, syncSite } from './site-sync';

describe('syncSite', () => {
  let work: string;
  let bundle: string;
  let root: string;

  const write = async (relative: string, content: string | Buffer) => {
    const file = join(bundle, ...relative.split('/'));

    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, content);
  };

  beforeEach(async () => {
    work = await mkdtemp(join(tmpdir(), 'site-sync-'));
    bundle = join(work, 'bundle');
    root = join(work, 'volume');
    await mkdir(bundle, { recursive: true });
    await mkdir(root, { recursive: true });
    await write('index.html', '<h1>v1</h1>');
    await write('img/a.jpg', 'JPEG');
  });

  afterEach(async () => {
    await rm(work, { recursive: true, force: true });
  });

  it('publishes the bundle: a versioned directory and a symlink Caddy serves', async () => {
    const result = await syncSite(root, 'home-lab', bundle);

    expect(result.status).toBe('updated');

    const live = join(root, 'sites', 'home-lab');

    expect(lstatSync(live).isSymbolicLink()).toBe(true);
    // The link is relative to its own directory, so it works wherever the volume is mounted.
    expect(readlinkSync(live)).toMatch(/^home-lab-[0-9a-f]{12}$/);
    expect(readFileSync(join(live, 'index.html'), 'utf8')).toBe('<h1>v1</h1>');
    expect(readFileSync(join(live, 'img', 'a.jpg'), 'utf8')).toBe('JPEG');
  });

  it('leaves an unchanged page alone', async () => {
    await syncSite(root, 'home-lab', bundle);

    const before = readlinkSync(join(root, 'sites', 'home-lab'));
    const again = await syncSite(root, 'home-lab', bundle);

    expect(again.status).toBe('unchanged');
    expect(readlinkSync(join(root, 'sites', 'home-lab'))).toBe(before);
  });

  it('switches to a changed page and keeps the previous version for the way back', async () => {
    await syncSite(root, 'home-lab', bundle);

    const first = readlinkSync(join(root, 'sites', 'home-lab'));

    await write('index.html', '<h1>v2</h1>');

    const second = await syncSite(root, 'home-lab', bundle);

    expect(second.status).toBe('updated');
    expect(readlinkSync(join(root, 'sites', 'home-lab'))).not.toBe(first);
    expect(
      readFileSync(join(root, 'sites', 'home-lab', 'index.html'), 'utf8'),
    ).toBe('<h1>v2</h1>');
    expect(existsSync(join(root, 'sites', first, 'index.html'))).toBe(true);
  });

  it('keeps only the newest two versions', async () => {
    for (const n of [1, 2, 3, 4]) {
      await write('index.html', `<h1>v${n}</h1>`);
      await syncSite(root, 'home-lab', bundle);
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    const dirs = (await readdir(join(root, 'sites'))).filter((name) =>
      name.startsWith('home-lab-'),
    );

    expect(dirs).toHaveLength(2);
  });

  it('rewrites a version directory left half-written by an interrupted run', async () => {
    const { version } = await readBundle(bundle);
    const stale = join(root, 'sites', `home-lab-${version}`);

    await mkdir(stale, { recursive: true });
    await writeFile(join(stale, 'junk.txt'), 'partial');

    await syncSite(root, 'home-lab', bundle);

    expect(existsSync(join(root, 'sites', 'home-lab', 'junk.txt'))).toBe(false);
    expect(existsSync(join(root, 'sites', 'home-lab', 'index.html'))).toBe(
      true,
    );
  });

  it('replaces a hand-made directory of the same name instead of failing', async () => {
    await mkdir(join(root, 'sites', 'home-lab'), { recursive: true });
    await writeFile(join(root, 'sites', 'home-lab', 'old.html'), 'old');

    const result = await syncSite(root, 'home-lab', bundle);

    expect(result.status).toBe('updated');
    expect(lstatSync(join(root, 'sites', 'home-lab')).isSymbolicLink()).toBe(
      true,
    );
    expect(existsSync(join(root, 'sites', 'home-lab', 'old.html'))).toBe(false);
  });

  it('takes only known kinds of file and no dotfiles, so a stray file of the source never goes public', async () => {
    await write('.env', 'SECRET=1');
    await write('notes.md', 'draft');
    await write('start.command', '#!/bin/bash');
    await write('img/.hidden.png', 'x');
    await write('app.js.map', '{}');

    await syncSite(root, 'home-lab', bundle);

    const live = join(root, 'sites', 'home-lab');

    expect((await readdir(live)).sort()).toEqual(['img', 'index.html']);
    expect(await readdir(join(live, 'img'))).toEqual(['a.jpg']);
  });

  it('publishes nothing for a bundle without index.html (and does not touch what is live)', async () => {
    await syncSite(root, 'home-lab', bundle);

    const live = readlinkSync(join(root, 'sites', 'home-lab'));
    const emptyBundle = join(work, 'empty');

    await mkdir(emptyBundle);
    await writeFile(join(emptyBundle, 'readme.txt'), 'no page');

    expect((await syncSite(root, 'home-lab', emptyBundle)).status).toBe(
      'empty',
    );
    expect(readlinkSync(join(root, 'sites', 'home-lab'))).toBe(live);
  });

  it('gives the same version for the same content, whatever the order of writing', async () => {
    const one = await readBundle(bundle);
    const copy = join(work, 'copy');

    await mkdir(join(copy, 'img'), { recursive: true });
    await writeFile(join(copy, 'img', 'a.jpg'), 'JPEG');
    await writeFile(join(copy, 'index.html'), '<h1>v1</h1>');

    expect((await readBundle(copy)).version).toBe(one.version);
  });

  it('allows what a page needs and nothing executable', () => {
    for (const ext of ['.html', '.css', '.js', '.jpg', '.svg', '.woff2'])
      expect(SITE_EXTENSIONS.has(ext)).toBe(true);
    for (const ext of ['.sh', '.command', '.php', '.map', '.env', '.py'])
      expect(SITE_EXTENSIONS.has(ext)).toBe(false);
  });

  it('works through a symlinked live name that already points at an older version', async () => {
    await mkdir(join(root, 'sites', 'home-lab-oldversion'), {
      recursive: true,
    });
    await writeFile(
      join(root, 'sites', 'home-lab-oldversion', 'index.html'),
      'old',
    );
    await symlink('home-lab-oldversion', join(root, 'sites', 'home-lab'));

    await syncSite(root, 'home-lab', bundle);

    expect(
      readFileSync(join(root, 'sites', 'home-lab', 'index.html'), 'utf8'),
    ).toBe('<h1>v1</h1>');
  });
});
