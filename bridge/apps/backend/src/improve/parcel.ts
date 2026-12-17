import { createHash } from 'crypto';

import { strFromU8, strToU8, type Zippable } from 'fflate';

import {
  type SnapshotFile,
  unzipBounded,
  type UnzipLimits,
  zipAsync,
} from '../common/zip';

export type { SnapshotFile, UnzipLimits } from '../common/zip';

// Builds the parcel a worker job consumes from a repository snapshot, and reads
// the worker's result parcel back. Same on-the-wire shape as reports' Subscription
// parcels (a zip of text files plus __subscription_manifest__.json carrying the
// issue), minus the contentHash/dictionary: this runs inside bridge on a public
// repository, so there is nothing to anonymize and no second machine to verify
// integrity against. The worker treats a parcel without a hash as a legacy one.
// Only those two are left out: the manifest is still stamped with a schemaVersion.

// Mirrors PROTOCOL_SCHEMA_VERSION in packages/protocol/src/manifest.ts; the backend
// deliberately does not depend on @pipe/protocol (parcel.spec.ts guards against drift).
export const PARCEL_SCHEMA_VERSION = 2;

export const MANIFEST_ENTRY = '__subscription_manifest__.json';
export const ASSET_PREFIX = '__issue_assets__/';

export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_TOTAL_BYTES = 15 * 1024 * 1024;
const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  '.next',
  '.cache',
  '__pycache__',
]);
// Runtime data a test or the app writes next to the code (bridge's multer staging dir, uploads/chat): gitignored, yet a snapshot of a worker's folder does
// not know .gitignore — so files a test run left there became part of «the change» (and of 109 files on main). A PREFIX, not a folder name: the
// source folder src/uploads/ is code.
const EXCLUDED_PREFIXES = ['bridge/apps/backend/uploads/'];
// What the worker is given besides the repository (A2): path → sha256 of every file, so `scripts/verify-changed.mjs` can tell in a snapshot
// with no .git what the worker changed. It is never a change itself.
export const BASELINE_ENTRY = '.pipe-baseline.json';
// The worker's own check of its result (A3, verification.ts): it travels in the result parcel and is never a change either.
export const VERIFY_RESULT_ENTRY = '.pipe-verify.json';
const EXCLUDED_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  BASELINE_ENTRY,
  VERIFY_RESULT_ENTRY,
]);

// Generated or vendored output (build info too: a committed .tsbuildinfo makes `tsc -b` skip emitting in CI) and lockfiles is never part of the snapshot, so it can never be part of a change
// either: a worker that builds before finishing leaves dist/ and friends in its result.
export function isExcludedPath(path: string): boolean {
  const segments = path.split('/');

  return (
    EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix)) ||
    segments.slice(0, -1).some((segment) => EXCLUDED_DIRS.has(segment)) ||
    EXCLUDED_FILES.has(segments[segments.length - 1]) ||
    segments[segments.length - 1].endsWith('.tsbuildinfo')
  );
}

export const MAX_CHANGED_FILES = 100;
export const MAX_CHANGED_BYTES = 3 * 1024 * 1024;

const utf8 = new TextDecoder('utf-8', { fatal: true });

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isText(bytes: Uint8Array): boolean {
  try {
    utf8.decode(bytes);

    return true;
  } catch {
    return false;
  }
}

// What the model gets to see: source and docs, not vendored or generated files,
// lockfiles, big files or binaries. Whatever is left out cannot be changed by the
// run either, which is also why the diff below is against exactly this set.
export function selectParcelFiles(files: SnapshotFile[]): SnapshotFile[] {
  const selected: SnapshotFile[] = [];
  let total = 0;

  for (const file of files) {
    if (isExcludedPath(file.path)) continue;
    if (file.bytes.length > MAX_FILE_BYTES || !isText(file.bytes)) continue;

    total += file.bytes.length;

    if (total > MAX_TOTAL_BYTES) {
      throw new Error(
        `The repository is too large to hand to a worker (over ${MAX_TOTAL_BYTES / 1024 / 1024} MB of text)`,
      );
    }

    selected.push(file);
  }

  return selected;
}

export interface IssueRef {
  number: number | string;
  title: string;
  body: string;
  repo: string;
  baseBranch: string;
}

export interface BuiltParcel {
  buffer: Buffer;
  /** path → sha256 of every file handed to the worker; the baseline for the diff. */
  baseline: Record<string, string>;
}

// path → sha256 of every snapshot file. It depends only on the snapshot, so
// several launches on one base SHA can hash it once and pass it in.
export function snapshotBaseline(
  files: SnapshotFile[],
): Record<string, string> {
  const baseline: Record<string, string> = {};
  for (const file of files) {
    baseline[file.path] = sha256(file.bytes);
  }
  return baseline;
}

export async function buildIssueParcel(
  files: SnapshotFile[],
  issue: IssueRef,
  now = new Date(),
  baseline: Record<string, string> = snapshotBaseline(files),
  options: { includeBaseline?: boolean } = {},
): Promise<BuiltParcel> {
  const entries: Zippable = {};

  for (const file of files) {
    // Binary assets are stored as they are: a picture or a model is already compressed, deflating it only costs time and memory
    // (and an async deflate of each large entry runs in a thread of its own).
    entries[file.path] = file.path.startsWith(ASSET_PREFIX)
      ? [file.bytes, { level: 0 }]
      : file.bytes;
  }

  if (options.includeBaseline) {
    entries[BASELINE_ENTRY] = strToU8(JSON.stringify(baseline));
  }

  entries[MANIFEST_ENTRY] = strToU8(
    JSON.stringify(
      {
        schemaVersion: PARCEL_SCHEMA_VERSION,
        issueId: String(issue.number),
        issueIid: String(issue.number),
        issueTitle: issue.title,
        issueDescription: issue.body,
        projectId: 0,
        branch: issue.baseBranch,
        createdAt: now.toISOString(),
        source: `github:${issue.repo}`,
      },
      null,
      2,
    ),
  );

  // A parcel is a short-lived transfer artifact: speed matters more than ratio.
  const zipped = await zipAsync(entries, 1);

  // A view of the zip, not a second copy of it.
  return {
    buffer: Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength),
    baseline,
  };
}

// What was sent is at most MAX_TOTAL_BYTES of text; the result may add the changes (MAX_CHANGED_BYTES) on top.
export const RESULT_UNZIP_LIMITS: UnzipLimits = {
  maxEntries: 10000,
  maxEntryBytes: MAX_CHANGED_BYTES,
  maxTotalBytes: MAX_TOTAL_BYTES + MAX_CHANGED_BYTES,
};

// The worker's result: every text file left on disk (edited, new, untouched), the
// binaries as __issue_assets__/ entries, and the manifest. Only the text files can
// be a change we publish.
export async function readResultParcel(
  data: Uint8Array,
  limits: UnzipLimits = RESULT_UNZIP_LIMITS,
): Promise<Map<string, Uint8Array>> {
  const result = new Map<string, Uint8Array>();

  for (const [name, bytes] of Object.entries(
    await unzipBounded(data, limits),
  )) {
    if (
      name.endsWith('/') ||
      name === MANIFEST_ENTRY ||
      name.startsWith(ASSET_PREFIX) ||
      isExcludedPath(name)
    )
      continue;

    result.set(name, bytes);
  }

  return result;
}

// What the worker's result says about its own check (null when it carries none, or an unreadable one).
export async function readResultVerification(
  data: Uint8Array,
  limits: UnzipLimits = RESULT_UNZIP_LIMITS,
): Promise<string | null> {
  const entry = (await unzipBounded(data, limits))[VERIFY_RESULT_ENTRY];

  return entry ? strFromU8(entry) : null;
}

// A snapshot with a worker's changes on it — what a second go at the task starts from (the baseline stays the ORIGINAL one, so the final diff is
// still against what the pull request will be made on).
export function applyChanges(
  files: SnapshotFile[],
  changes: Change[],
): SnapshotFile[] {
  const byPath = new Map(files.map((file) => [file.path, file]));

  for (const change of changes) {
    if (change.kind === 'deleted') byPath.delete(change.path);
    else if (change.bytes) {
      byPath.set(change.path, { path: change.path, bytes: change.bytes });
    }
  }

  return [...byPath.values()];
}

export interface Change {
  path: string;
  kind: 'modified' | 'added' | 'deleted';
  bytes?: Uint8Array;
}

// Against the baseline of what the worker was given. A file missing from the result
// is a deletion only if it was in the baseline (the model removed it).
export function diffResult(
  baseline: Record<string, string>,
  result: Map<string, Uint8Array>,
): Change[] {
  const changes: Change[] = [];

  for (const [path, bytes] of result) {
    if (!(path in baseline)) changes.push({ path, kind: 'added', bytes });
    else if (baseline[path] !== sha256(bytes))
      changes.push({ path, kind: 'modified', bytes });
  }

  for (const path of Object.keys(baseline)) {
    if (!result.has(path)) changes.push({ path, kind: 'deleted' });
  }

  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

export function describeChanges(changes: Change[]): string {
  const count = (kind: Change['kind']) =>
    changes.filter((change) => change.kind === kind).length;

  return `${count('modified')} изменено, ${count('added')} добавлено, ${count('deleted')} удалено`;
}

export function utf8Text(bytes: Uint8Array): string {
  return strFromU8(bytes);
}
