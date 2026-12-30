// Subpath import (not the package root) so bridge's browser bundle only
// pulls in the isomorphic dictionary module, not @pipe/protocol's Node-only
// pieces (encryption.ts uses node:crypto, pack.ts/walk.ts use adm-zip/fs) —
// importing the root barrel here broke `vite build` for exactly that reason.
import { applyDictionary, dictionaryFromEntries } from '@pipe/protocol/dictionary';

import { PurgeEntry } from '../../store/api';
import { TEXT_EXTENSIONS } from '../StoragePage/textFiles';

export type Direction = 'keyToValue' | 'valueToKey';

// The longest-first, Unicode-boundary substitution now lives in
// @pipe/protocol, shared with sync's dictionary.ts and reports'
// subscription/dictionary.ts. Re-exported here so existing imports
// (`from './purgeUtils'`) don't need to change.
export { applyDictionary };

const SUGGESTION_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randomToken(length: number): string {
  let result = '';
  for (let i = 0; i < length; i++) {
    result +=
      SUGGESTION_ALPHABET[Math.floor(Math.random() * SUGGESTION_ALPHABET.length)];
  }
  return result;
}

// Same length as the key, retried a few times against the values already in
// use so the suggestion is unique out of the box — the user can still type
// over it before submitting.
export function suggestUniqueValue(length: number, taken: Set<string>): string {
  if (length <= 0) return '';

  for (let attempt = 0; attempt < 50; attempt++) {
    const candidate = randomToken(length);
    if (!taken.has(candidate)) return candidate;
  }

  return randomToken(length);
}

export function buildDictionary(
  entries: PurgeEntry[],
  direction: Direction,
): Map<string, string> {
  return dictionaryFromEntries(entries, direction);
}

export interface ImportedEntry {
  key: string;
  value: string;
}

// Matches the file format used by the ntlstl/purge desktop app (a plain
// JSON array of { key, value }, no envelope) so a dictionary exported from
// either app can be imported into the other. That app only requires a
// non-empty `key` — `value` can be missing/empty — so entries are validated
// the same way here; an empty value just won't survive createEntry (the
// backend requires one), which the import loop already reports as skipped.
export function parseImportedEntries(raw: string): ImportedEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Файл повреждён или не является корректным JSON');
  }

  if (!Array.isArray(parsed)) {
    throw new Error('Файл должен содержать массив пар { key, value }');
  }

  const entries = parsed.map((item, index) => {
    const key = (item as { key?: unknown } | null)?.key;
    if (typeof key !== 'string' || !key.trim()) {
      throw new Error(`Запись №${index + 1}: отсутствует или пустой "key"`);
    }

    const value = (item as { value?: unknown } | null)?.value;
    return {
      key: key.trim(),
      value: typeof value === 'string' ? value.trim() : String(value ?? ''),
    };
  });

  if (entries.length === 0) {
    throw new Error('Файл не содержит ни одной пары');
  }

  return entries;
}

// Same length as the real text (like a browser password field) so the row
// still hints at content shape without revealing it.
export function mask(value: string): string {
  return '•'.repeat(Math.min(value.length, 40));
}

export const MAX_OPEN_FILE_BYTES = 5 * 1024 * 1024;

const EXTRA_OPEN_EXTENSIONS = ['log', 'csv'];

// What the file picker offers; isOpenableTextFile re-checks after the pick
// because a user can bypass `accept`.
export const OPEN_FILE_ACCEPT = [...Array.from(TEXT_EXTENSIONS), ...EXTRA_OPEN_EXTENSIONS, 'example']
  .map((ext) => `.${ext}`)
  .join(',');

// Storage's text extensions plus .log, .csv and .env.example.
export function isOpenableTextFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.env.example')) return true;
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return false;
  const ext = lower.slice(dot + 1);
  return TEXT_EXTENSIONS.has(ext) || EXTRA_OPEN_EXTENSIONS.includes(ext);
}

// report.log -> report.purged.log (.restored. for the reverse direction);
// with no opened file, purge-<date>.txt.
export function purgedFileName(name: string | null, direction: Direction): string {
  if (!name) return `purge-${new Date().toISOString().slice(0, 10)}.txt`;
  const marker = direction === 'keyToValue' ? 'purged' : 'restored';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return `${name}.${marker}`;
  return `${name.slice(0, dot)}.${marker}${name.slice(dot)}`;
}
