import { createHash } from 'node:crypto';

import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { strToU8, type Zippable } from 'fflate';

import { SharedAsyncCache } from '../common/shared-async-cache';
import { readZipball, zipAsync } from '../common/zip';
import { GithubApiService } from '../loop/github-api.service';
import {
  parseSigningKeys,
  type SigningKey,
  signRelease,
} from './release-signing';

const BASE_BRANCH = 'main';
// How long the resolved head of main is trusted before GitHub is asked again.
const SHA_TTL_MS = 60_000;
// After a build of a sha fails, it is not started again for this long — each attempt downloads the whole-repo zipball.
const BUILD_FAILURE_COOLDOWN_MS = 5 * 60_000;
// reports/package.json depends on @pipe/protocol via a plain relative
// `file:../../../packages/protocol` path (not rewritten here, not a
// workspace range) — bundling protocol alongside reports/, at the same
// relative depth it has in the real monorepo, makes that path resolve
// correctly in the extracted zip with no rewriting needed.
const INCLUDED_SEGMENTS = ['reports/', 'packages/protocol/'];

// What the owner's reports needs to know about the build on offer. The release id is a hash of the CONTENT that goes into
// the zip (reports/ and packages/protocol/), not of a commit: a merge elsewhere in the repository (bridge, worker, docs)
// leaves it unchanged, so "a new version is available" is only ever said when reports itself changed.
export interface ReportsReleaseSigningStatus {
  enabled: boolean;
  keyIds: string[];
  invalid: number;
}

export interface ReportsReleaseInfo {
  // The head of main this build was cut from.
  sha: string;
  shortSha: string;
  releaseId: string;
  shortId: string;
  // reports/package.json's version — for people to read, never compared.
  version: string | null;
  // Of the zip itself, so the receiver can check what it downloaded.
  sha256: string;
  size: number;
  // `keyId:base64` — one signature per signing key configured on bridge (REPORTS_RELEASE_SIGNING_KEYS); empty when none is.
  signatures: string[];
}

// What the owner's running reports reported about itself at its last check.
export interface ReportsReleaseInstalled {
  releaseId: string;
  shortId: string;
  checkedAt: string;
}

// What the zip carries as reports/release.json: the receiver reads its own version from it, and uses `files` to remove
// what a later release no longer has.
export interface ReleaseManifest {
  releaseId: string;
  shortId: string;
  version: string | null;
  sourceSha: string;
  files: string[];
}

export const RELEASE_MANIFEST_PATH = 'reports/release.json';

interface BuiltRelease {
  sha: string;
  bytes: Uint8Array;
  info: ReportsReleaseInfo;
}

@Injectable()
export class ReportsReleaseService {
  // Single-entry cache: the output depends only on the base SHA.
  private readonly releases = new SharedAsyncCache<BuiltRelease>({
    maxEntries: 1,
  });

  private readonly logger = new Logger(ReportsReleaseService.name);
  // The last release that was built successfully: `info` answers from it while a newer one is being built.
  private lastBuilt: BuiltRelease | null = null;
  // The last build that failed: until the cooldown passes nobody retries that sha.
  private failedBuild: { sha: string; error: Error; at: number } | null = null;
  private resolvedSha: {
    promise: Promise<string>;
    at: number;
    value?: string;
  } | null = null;

  // Which release the owner's running reports said it has, at its last check — in memory, the next check refills it.
  private checkIn: { releaseId: string; at: Date } | null = null;

  private signingKeys: SigningKey[] | null = null;
  private invalidSigningKeys = 0;

  constructor(
    private readonly githubApi: GithubApiService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  // Read once: the keys are a secret of this process, not something to re-parse for every release.
  private getSigningKeys(): SigningKey[] {
    if (this.signingKeys) return this.signingKeys;

    const { keys, invalid } = parseSigningKeys(
      this.configService?.get<string>('REPORTS_RELEASE_SIGNING_KEYS'),
    );

    if (invalid.length > 0) {
      this.logger.warn(
        `REPORTS_RELEASE_SIGNING_KEYS: не читаются ключи № ${invalid.join(', ')} (нужен Ed25519, PKCS#8 DER в base64) — релиз подписывается остальными (${keys.length})`,
      );
    }

    this.signingKeys = keys;
    this.invalidSigningKeys = invalid.length;

    return keys;
  }

  // For the public «is signing on» answer: key ids (hashes of public keys) and counts only.
  getSigningStatus(): ReportsReleaseSigningStatus {
    const keys = this.getSigningKeys();

    return {
      enabled: keys.length > 0,
      keyIds: keys.map((key) => key.keyId),
      invalid: this.invalidSigningKeys,
    };
  }

  recordCheckIn(checkIn: { releaseId: string; at: Date }): void {
    this.checkIn = checkIn;
  }

  getInstalled(): ReportsReleaseInstalled | null {
    if (!this.checkIn) return null;

    return {
      releaseId: this.checkIn.releaseId,
      shortId: this.checkIn.releaseId.slice(0, 12),
      checkedAt: this.checkIn.at.toISOString(),
    };
  }

  private assertConfigured(): void {
    if (!this.githubApi.isConfigured()) {
      throw new ServiceUnavailableException(
        'GitHub не настроен: задайте GITHUB_REPO и LOOP_GITHUB_TOKEN на bridge',
      );
    }
  }

  async getInfo(): Promise<ReportsReleaseInfo> {
    this.assertConfigured();

    const last = this.lastBuilt;

    if (!last) {
      const sha = await this.resolveSha();

      this.assertNotCoolingDown(sha);

      return (await this.buildFor(sha)).info;
    }

    // Stale-while-revalidate: a good release is in memory, so never make the caller wait on GitHub for the head of main.
    const cached = this.resolvedSha;

    if (cached && Date.now() - cached.at < SHA_TTL_MS) {
      // Fresh and already known: use it. Still in flight: the call that started it acts on the result.
      if (cached.value !== undefined) this.reconcile(cached.value, last);

      return last.info;
    }

    this.resolveSha().then(
      (sha) => this.reconcile(sha, this.lastBuilt ?? last),
      (err: unknown) => {
        this.logger.warn(
          `Фоновая проверка головы ${BASE_BRANCH} не удалась, отдаётся последний релиз: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      },
    );

    return last.info;
  }

  // main may have moved: build the new release in the background; callers keep getting the previous one meanwhile.
  private reconcile(sha: string, last: BuiltRelease): void {
    if (last.sha === sha || this.isCoolingDown(sha)) return;

    this.buildFor(sha).catch((err: unknown) => {
      this.logger.warn(
        `Фоновая сборка reports-release для ${sha.slice(0, 7)} не удалась: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }

  private resolveSha(): Promise<string> {
    const cached = this.resolvedSha;

    if (cached && Date.now() - cached.at < SHA_TTL_MS) return cached.promise;

    const promise = this.githubApi.getBranchSha(BASE_BRANCH);
    const entry: { promise: Promise<string>; at: number; value?: string } = {
      promise,
      at: Date.now(),
    };

    this.resolvedSha = entry;
    promise.then(
      (value) => {
        entry.value = value;
      },
      () => {
        if (this.resolvedSha === entry) this.resolvedSha = null;
      },
    );

    return promise;
  }

  private isCoolingDown(sha: string): boolean {
    const failed = this.failedBuild;

    return (
      failed !== null &&
      failed.sha === sha &&
      Date.now() - failed.at < BUILD_FAILURE_COOLDOWN_MS
    );
  }

  private assertNotCoolingDown(sha: string): void {
    if (this.isCoolingDown(sha)) {
      throw new ServiceUnavailableException(this.failedBuild?.error.message);
    }
  }

  private async buildFor(sha: string): Promise<BuiltRelease> {
    let built: BuiltRelease;

    try {
      built = await this.releases.get(sha, () => this.buildReportsZip(sha));
    } catch (err) {
      this.failedBuild = {
        sha,
        error: err instanceof Error ? err : new Error(String(err)),
        at: Date.now(),
      };

      throw err;
    }

    this.failedBuild = null;
    this.lastBuilt = built;

    return built;
  }

  // Re-packs reports/ plus packages/protocol/ out of the whole-repo zipball
  // — everything reports/package.json's dependency graph needs — so the
  // result can be unzipped standalone (no other part of the monorepo
  // required) and built with the usual `npm install && npm run build` in
  // each of the two folders. protocol's dist/ is gitignored, so it still
  // isn't prebuilt inside the zip; there is no way around that short of
  // compiling it server-side here, which this deliberately doesn't do.
  async downloadReportsZip(): Promise<Uint8Array> {
    return (await this.getRelease()).bytes;
  }

  async getRelease(): Promise<{ bytes: Uint8Array; info: ReportsReleaseInfo }> {
    this.assertConfigured();

    const sha = await this.resolveSha();

    this.assertNotCoolingDown(sha);

    return this.buildFor(sha);
  }

  private async buildReportsZip(sha: string): Promise<BuiltRelease> {
    const zipball = await this.githubApi.downloadZipball(sha);
    let anyFile = false;
    // readZipball strips the zipball's single "<owner>-<repo>-<shortsha>/" root folder. Only reports/ and packages/protocol/
    // are inflated — the rest of the monorepo (bridge, worker, docs…) is skipped without being decompressed.
    const snapshot = await readZipball(zipball, (path) => {
      anyFile = true;

      return INCLUDED_SEGMENTS.some((segment) => path.startsWith(segment));
    });

    if (!anyFile) {
      throw new Error('GitHub вернул пустой архив');
    }

    const output: Zippable = {};

    for (const { path, bytes } of snapshot) output[path] = bytes;

    if (!Object.keys(output).some((path) => path.startsWith('reports/'))) {
      throw new Error('В репозитории не нашлось папки reports/');
    }

    if (
      !Object.keys(output).some((path) => path.startsWith('packages/protocol/'))
    ) {
      throw new Error('В репозитории не нашлось папки packages/protocol/');
    }

    const files = Object.keys(output).sort();
    const releaseId = hashContents(output as Record<string, Uint8Array>, files);
    const manifest: ReleaseManifest = {
      releaseId,
      shortId: releaseId.slice(0, 12),
      version: readVersion(
        output['reports/package.json'] as Uint8Array | undefined,
      ),
      sourceSha: sha,
      files,
    };

    const manifestBytes = strToU8(JSON.stringify(manifest, null, 2));

    output[RELEASE_MANIFEST_PATH] = manifestBytes;

    const bytes = await zipAsync(output, 6);

    return {
      sha,
      bytes,
      info: {
        sha,
        shortSha: sha.slice(0, 7),
        releaseId,
        shortId: manifest.shortId,
        version: manifest.version,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.byteLength,
        signatures: signRelease(
          this.getSigningKeys(),
          releaseId,
          createHash('sha256').update(manifestBytes).digest('hex'),
        ),
      },
    };
  }
}

// The id of a release: the paths and bytes of every file that goes into the zip, in path order.
function hashContents(
  entries: Record<string, Uint8Array>,
  sortedPaths: string[],
): string {
  const hash = createHash('sha256');

  for (const path of sortedPaths) {
    const content = entries[path];

    hash
      .update(path)
      .update('\0')
      .update(String(content.byteLength))
      .update('\0')
      .update(content);
  }

  return hash.digest('hex');
}

function readVersion(packageJson: Uint8Array | undefined): string | null {
  if (!packageJson) return null;

  try {
    const { version } = JSON.parse(Buffer.from(packageJson).toString()) as {
      version?: unknown;
    };

    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}
