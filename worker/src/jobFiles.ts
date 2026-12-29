import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { PackedAsset, PackedFile } from '@pipe/protocol';

import { EXCLUDED_RESULT_DIRS, isCredentialFileName, listFilesRecursively } from './fsWalk.js';
import type { ExtractedParcel } from './parcel.js';
import { resolveInDir } from '@pipe/protocol/resolveInDir';

// Same as bridge's WORKER_RESULT_MAX_BYTES (bridge/apps/backend/src/worker/config/result-upload.config.ts): bridge refuses a bigger result.
export const MAX_RESULT_BYTES = 200 * 1024 * 1024;
const LARGEST_NAMED = 5;

function formatMb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export class ResultTooLargeError extends Error {
  constructor(
    readonly totalBytes: number,
    readonly limitBytes: number,
    readonly largest: { relPath: string; size: number }[],
  ) {
    super(
      `result is ${formatMb(totalBytes)} (limit ${formatMb(limitBytes)}): ${largest.map((f) => `${f.relPath} ${formatMb(f.size)}`).join(', ')}`,
    );
    this.name = 'ResultTooLargeError';
  }
}

function isExcludedResultPath(relPath: string): boolean {
  return relPath.split(/[\\/]/).some((segment) => EXCLUDED_RESULT_DIRS.has(segment));
}

function decodeUtf8Strict(bytes: Buffer): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

// Lays the parcel's text files and binary assets out in the job directory.
export function writeParcelToDir(dir: string, parcel: ExtractedParcel): void {
  const entries: { relPath: string; data: string | Buffer }[] = [
    ...parcel.files.map((file) => ({ relPath: file.relPath, data: file.content })),
    ...parcel.assets.map((asset) => ({ relPath: asset.relPath, data: Buffer.from(asset.base64, 'base64') })),
  ];
  for (const { relPath, data } of entries) {
    const destination = resolveInDir(dir, relPath);
    mkdirSync(path.dirname(destination), { recursive: true });
    if (typeof data === 'string') writeFileSync(destination, data, 'utf-8');
    else writeFileSync(destination, data);
  }
}

function sourceHasPath(source: Pick<ExtractedParcel, 'files' | 'assets'>, relPath: string): boolean {
  return source.files.some((f) => f.relPath === relPath) || source.assets.some((a) => a.relPath === relPath);
}

function sameAsSource(source: Pick<ExtractedParcel, 'files' | 'assets'>, relPath: string, bytes: Buffer): boolean {
  const file = source.files.find((f) => f.relPath === relPath);
  if (file) return Buffer.from(file.content, 'utf-8').equals(bytes);
  const asset = source.assets.find((a) => a.relPath === relPath);
  return asset ? Buffer.from(asset.base64, 'base64').equals(bytes) : false;
}

// Re-reads every file currently on disk as the result's file set: edits, new files the model created — and the binary assets the
// parcel brought too. What the result says about a file is what is on the disk NOW: a drawing the model regenerated comes back
// as the new version (it used to come back as the one the parcel brought, so the update was lost), and a file the model deleted
// is simply not there (it used to be returned all the same, so the deletion was lost). Files that aren't valid UTF-8 (images,
// archives, compiled output) can't go through PackedFile's text content without corruption, so they travel as assets (raw
// bytes -> base64). Tool state dirs (.claude/, node_modules/) are never part of the result.
export function collectResult(
  dir: string,
  redact?: (text: string) => string,
  log?: (message: string) => void,
  source?: Pick<ExtractedParcel, 'files' | 'assets'>,
  maxBytes: number = MAX_RESULT_BYTES,
): { files: PackedFile[]; assets: PackedAsset[]; skipped: string[] } {
  const files: PackedFile[] = [];
  const assets: PackedAsset[] = [];
  const skipped: string[] = [];
  // Size budget first: nothing is read into memory when the result would be refused by bridge anyway.
  const sizes: { relPath: string; size: number }[] = [];
  const candidates = listFilesRecursively(dir, dir, EXCLUDED_RESULT_DIRS).filter((relPath) => {
    if (isExcludedResultPath(relPath)) return false;
    if (isCredentialFileName(path.basename(relPath)) && !(source && sourceHasPath(source, relPath))) {
      log?.(`Left out a credential file: ${relPath}\n`);
      return false;
    }
    try {
      sizes.push({ relPath, size: lstatSync(path.join(dir, relPath)).size });
    } catch {
      // vanished: the read below reports it as skipped
    }
    return true;
  });
  const total = sizes.reduce((sum, f) => sum + f.size, 0);
  if (total > maxBytes) {
    throw new ResultTooLargeError(total, maxBytes, sizes.sort((a, b) => b.size - a.size).slice(0, LARGEST_NAMED));
  }
  for (const relPath of candidates) {
    // A credential-named file the run created is left out before it is read; one the parcel brought is kept if unchanged.
    const credentialName = isCredentialFileName(path.basename(relPath));
    const inSource = credentialName && source ? sourceHasPath(source, relPath) : false;
    let bytes: Buffer;
    try {
      bytes = readFileSync(path.join(dir, relPath));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EACCES' || code === 'EPERM' || code === 'ENOENT') {
        skipped.push(relPath);
        log?.(`Skipped unreadable file ${relPath} (${code})\n`);
        continue;
      }
      throw error;
    }
    if (inSource && source && !sameAsSource(source, relPath, bytes)) {
      log?.(`Left out a credential file: ${relPath}\n`);
      continue;
    }
    const text = decodeUtf8Strict(bytes);
    if (text === undefined) assets.push({ relPath, base64: bytes.toString('base64') });
    else {
      const masked = redact ? redact(text) : text;
      if (masked !== text) log?.(`Masked a credential in ${relPath}\n`);
      files.push({ relPath, content: masked });
    }
  }
  return { files, assets, skipped };
}

// Paths the run added or modified relative to the parcel it was given (sorted). Content only decides "modified"; it is never returned.
export function changedFiles(
  parcel: Pick<ExtractedParcel, 'files' | 'assets'>,
  collected: { files: PackedFile[]; assets: PackedAsset[] },
): string[] {
  const before = new Map<string, string>();
  for (const file of parcel.files) before.set(file.relPath, `t:${file.content}`);
  for (const asset of parcel.assets) before.set(asset.relPath, `b:${asset.base64}`);
  const changed: string[] = [];
  for (const file of collected.files) if (before.get(file.relPath) !== `t:${file.content}`) changed.push(file.relPath);
  for (const asset of collected.assets) if (before.get(asset.relPath) !== `b:${asset.base64}`) changed.push(asset.relPath);
  return changed.sort();
}

const MAX_LISTED_CHANGED_FILES = 20;

export function describeChangedFiles(names: string[]): string {
  if (names.length === 0) return 'Before the time limit the run left no files changed\n';
  const shown = names.slice(0, MAX_LISTED_CHANGED_FILES).join(', ');
  const more = names.length > MAX_LISTED_CHANGED_FILES ? `, … (+${names.length - MAX_LISTED_CHANGED_FILES} more)` : '';
  return `Before the time limit the run had changed ${names.length} files: ${shown}${more}\n`;
}
