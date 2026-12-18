import { createHash, randomUUID } from 'crypto';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'fs/promises';
import { dirname, extname, join } from 'path';

// A landing page that ships WITH the release of bridge (promo/sites/<name>, copied into the image by the build) is put into the `landing_site` volume at
//   sites/<name>-<version>/…   one directory per version of the files (the version is a hash of their content)
//   sites/<name>              a symlink to the live one
// where Caddy serves it from, on its own host (home-lab.ntlstl.dev, infra/bridge-pi/Caddyfile). So the page is served by Caddy from the volume like the
// proto-450 one — it does not depend on a running backend, and a board that takes over with an empty volume gets it again when its bridge starts.
// The switch is one atomic rename of the symlink: a visitor never sees a half-written site. An unchanged page is not rewritten. Only a known kind of file
// is taken from the bundle (a page, its styles and scripts, images, fonts), so a stray file of the source directory never goes public.

export const SITE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.html',
  '.css',
  '.js',
  '.json',
  '.txt',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.woff2',
  '.mp4',
]);

const KEEP_VERSIONS = 2;

export interface BundleFile {
  /** Path inside the site, with `/`. */
  path: string;
  bytes: Buffer;
}

export type SiteSyncResult =
  | { status: 'unchanged' | 'updated'; version: string; files: number }
  | { status: 'empty' };

async function walk(dir: string, prefix = ''): Promise<BundleFile[]> {
  const out: BundleFile[] = [];

  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;

    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      out.push(...(await walk(join(dir, entry.name), relative)));
    } else if (
      entry.isFile() &&
      SITE_EXTENSIONS.has(extname(entry.name).toLowerCase())
    ) {
      out.push({
        path: relative,
        bytes: await readFile(join(dir, entry.name)),
      });
    }
  }

  return out;
}

/** The files of a bundled site, in a stable order, and the version they make (a hash of their paths and bytes). */
export async function readBundle(
  dir: string,
): Promise<{ files: BundleFile[]; version: string }> {
  const files = (await walk(dir)).sort((a, b) => a.path.localeCompare(b.path));
  const hash = createHash('sha256');

  for (const file of files) {
    hash.update(`${file.path}\0${file.bytes.length}\0`);
    hash.update(file.bytes);
  }

  return { files, version: hash.digest('hex').slice(0, 12) };
}

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** Makes `<root>/sites/<name>` point at the bundle's current version, writing it first when that version is not there yet. */
export async function syncSite(
  root: string,
  name: string,
  bundleDir: string,
): Promise<SiteSyncResult> {
  const { files, version } = await readBundle(bundleDir);

  if (!files.some((file) => file.path === 'index.html'))
    return { status: 'empty' };

  const sites = join(root, 'sites');
  const dirName = `${name}-${version}`;
  const live = join(sites, name);
  const target = join(sites, dirName);

  await mkdir(sites, { recursive: true });

  const pointsAtTarget =
    (await readlink(live).catch(() => null)) === dirName &&
    (await stat(join(target, 'index.html')).then(
      () => true,
      () => false,
    ));

  if (pointsAtTarget)
    return { status: 'unchanged', version, files: files.length };

  // A directory left by an interrupted earlier write is not trusted: it is rewritten whole.
  const staged = join(sites, `.${dirName}.${randomUUID().slice(0, 8)}`);

  try {
    for (const file of files) {
      const destination = join(staged, ...file.path.split('/'));

      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, file.bytes);
    }

    await rm(target, { recursive: true, force: true });
    await rename(staged, target);
  } catch (error) {
    await rm(staged, { recursive: true, force: true });
    throw error;
  }

  // `live` may be a real directory (a hand-made one): it is moved aside so that the name can become the symlink.
  if ((await exists(live)) && !(await lstat(live)).isSymbolicLink()) {
    await rename(live, join(sites, `.${name}.replaced-${Date.now()}`));
  }

  const link = join(sites, `.${name}.link-${randomUUID().slice(0, 8)}`);

  await symlink(dirName, link);
  await rename(link, live);
  await prune(sites, name, dirName);

  return { status: 'updated', version, files: files.length };
}

// The newest KEEP_VERSIONS versions stay (the way back is one `ln -sfn`); the older ones go.
async function prune(
  sites: string,
  name: string,
  current: string,
): Promise<void> {
  const prefix = `${name}-`;
  const versions: Array<{ name: string; mtime: number }> = [];

  for (const entry of await readdir(sites, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;

    versions.push({
      name: entry.name,
      mtime: (await stat(join(sites, entry.name))).mtimeMs,
    });
  }

  versions.sort((a, b) => b.mtime - a.mtime);

  for (const old of versions.slice(KEEP_VERSIONS)) {
    if (old.name !== current) {
      await rm(join(sites, old.name), { recursive: true, force: true });
    }
  }
}
