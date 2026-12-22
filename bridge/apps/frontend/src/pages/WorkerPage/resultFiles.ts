import { unzipSync } from 'fflate';

const MANIFEST_NAMES = new Set(['__sync_manifest__.json', '__subscription_manifest__.json']);

export const MAX_PREVIEW_BYTES = 200 * 1024;

export interface ResultFile {
  path: string;
  size: number;
}

// Directory entries (trailing slash) and the parcel manifest are not files the owner cares about.
function isListed(path: string): boolean {
  return !path.endsWith('/') && !MANIFEST_NAMES.has(path);
}

export function listResultFiles(bytes: Uint8Array): ResultFile[] {
  const entries = unzipSync(bytes, { filter: (file) => isListed(file.name) });

  return Object.entries(entries)
    .map(([path, data]) => ({ path, size: data.length }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function isMarkdownFile(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

// Null when the entry is missing, binary (has a NUL byte) or too big to show in place.
export function readResultText(bytes: Uint8Array, path: string): string | null {
  const entries = unzipSync(bytes, { filter: (file) => file.name === path });
  const data = entries[path];

  if (!data || data.length > MAX_PREVIEW_BYTES || data.includes(0)) return null;

  return new TextDecoder('utf-8').decode(data);
}

// Same rules as readResultText, applied to the source parcel.
export function readSourceText(sourceBytes: Uint8Array, path: string): string | null {
  return readResultText(sourceBytes, path);
}

export const MAX_DIFF_LINES = 3000;
const DIFF_CONTEXT = 3;

export interface DiffLine {
  kind: ' ' | '+' | '-';
  text: string;
}

// Line diff via LCS; null when either side is over MAX_DIFF_LINES. Unchanged runs longer than
// 2 * DIFF_CONTEXT are cut to DIFF_CONTEXT lines on each side of a change, with a '…' marker.
export function lineDiff(before: string, after: string): DiffLine[] | null {
  const a = before.split('\n');
  const b = after.split('\n');

  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;

  const all = editScript(a, b);
  const out: DiffLine[] = [];
  let k = 0;

  while (k < all.length) {
    if (all[k].kind !== ' ') {
      out.push(all[k]);
      k += 1;
      continue;
    }

    let end = k;

    while (end < all.length && all[end].kind === ' ') end += 1;

    const run = all.slice(k, end);
    const head = k === 0 ? 0 : DIFF_CONTEXT;
    const tail = end === all.length ? 0 : DIFF_CONTEXT;

    if (run.length > head + tail + 1) {
      out.push(...run.slice(0, head), { kind: ' ', text: '…' }, ...run.slice(run.length - tail));
    } else {
      out.push(...run);
    }

    k = end;
  }

  return out;
}

// The uncut edit script (every line marked ' ', '+' or '-'), shared by lineDiff and buildPatch.
function editScript(a: string[], b: string[]): DiffLine[] {
  let start = 0;

  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;

  let endA = a.length;
  let endB = b.length;

  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const n = endA - start;
  const m = endB - start;
  const width = m + 1;
  const table = new Uint16Array((n + 1) * width);

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[start + i] === b[start + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }

  const all: DiffLine[] = [];

  for (let i = 0; i < start; i += 1) all.push({ kind: ' ', text: a[i] });

  let i = 0;
  let j = 0;

  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      all.push({ kind: ' ', text: a[start + i] });
      i += 1;
      j += 1;
    } else if (i < n && (j >= m || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      all.push({ kind: '-', text: a[start + i] });
      i += 1;
    } else {
      all.push({ kind: '+', text: b[start + j] });
      j += 1;
    }
  }

  for (let k = endA; k < a.length; k += 1) all.push({ kind: ' ', text: a[k] });

  return all;
}

export type FileChange = 'added' | 'modified' | 'unchanged';

export interface ComparedFile extends ResultFile {
  change: FileChange;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;

  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
}

// Byte-compares the result tree with the source parcel it was produced from; throws when either is not a zip.
export function compareWithSource(result: Uint8Array, source: Uint8Array): { files: ComparedFile[]; deleted: string[] } {
  const filter = (file: { name: string }) => isListed(file.name);
  const after = unzipSync(result, { filter });
  const before = unzipSync(source, { filter });
  const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  const files = Object.keys(after)
    .sort(byPath)
    .map((path): ComparedFile => {
      const data = after[path];
      const old = before[path];
      const change: FileChange = !old ? 'added' : sameBytes(old, data) ? 'unchanged' : 'modified';

      return { path, size: data.length, change };
    });
  const deleted = Object.keys(before)
    .filter((path) => !(path in after))
    .sort(byPath);

  return { files, deleted };
}

interface Hunk {
  header: string;
  lines: string[];
}

// Unified-diff hunks (DIFF_CONTEXT lines of context) from an uncut edit script.
function buildHunks(script: DiffLine[]): Hunk[] {
  const changes: number[] = [];

  script.forEach((line, index) => {
    if (line.kind !== ' ') changes.push(index);
  });

  const hunks: Hunk[] = [];
  let g = 0;

  while (g < changes.length) {
    let last = changes[g];
    let h = g + 1;

    while (h < changes.length && changes[h] - last <= 2 * DIFF_CONTEXT) {
      last = changes[h];
      h += 1;
    }

    const from = Math.max(0, changes[g] - DIFF_CONTEXT);
    const to = Math.min(script.length, last + DIFF_CONTEXT + 1);
    let oldStart = 1;
    let newStart = 1;

    for (let i = 0; i < from; i += 1) {
      if (script[i].kind !== '+') oldStart += 1;
      if (script[i].kind !== '-') newStart += 1;
    }

    const slice = script.slice(from, to);
    const oldLen = slice.filter((line) => line.kind !== '+').length;
    const newLen = slice.filter((line) => line.kind !== '-').length;
    const range = (start: number, len: number) => (len === 1 ? `${start}` : `${len === 0 ? start - 1 : start},${len}`);

    hunks.push({
      header: `@@ -${range(oldStart, oldLen)} +${range(newStart, newLen)} @@`,
      lines: slice.map((line) => (line.text.endsWith(NO_EOL) ? `${line.kind}${line.text.slice(0, -NO_EOL.length)}\n\\ No newline at end of file` : `${line.kind}${line.text}`)),
    });
    g = h;
  }

  return hunks;
}

// A last line without a trailing newline differs from the same text with one: the marker keeps them apart.
const NO_EOL = '\u0000noeol';

// Null when the bytes are binary (NUL byte or invalid UTF-8) or have more than MAX_DIFF_LINES lines.
function toLines(data: Uint8Array | undefined): string[] | null {
  if (!data) return [];
  if (data.includes(0)) return null;

  let text: string;

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return null;
  }

  if (text === '') return [];

  const lines = text.split('\n');
  const endsWithNewline = lines[lines.length - 1] === '';

  if (endsWithNewline) lines.pop();
  else lines[lines.length - 1] += NO_EOL;

  return lines.length > MAX_DIFF_LINES ? null : lines;
}

export interface PatchResult {
  patch: string;
  // Files that could only be mentioned as «Binary files … differ» (binary or too long).
  skipped: string[];
}

// Git-applicable unified diff of the result against its source parcel (manifest and unchanged files left out).
export function buildPatchResult(result: Uint8Array, source: Uint8Array): PatchResult {
  const filter = (file: { name: string }) => isListed(file.name);
  const after = unzipSync(result, { filter });
  const before = unzipSync(source, { filter });
  const { files, deleted } = compareWithSource(result, source);
  const entries = [
    ...files.filter((file) => file.change !== 'unchanged').map((file) => ({ path: file.path, change: file.change })),
    ...deleted.map((path) => ({ path, change: 'deleted' as const })),
  ].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  const out: string[] = [];
  const skipped: string[] = [];

  for (const { path, change } of entries) {
    out.push(`diff --git a/${path} b/${path}`);

    if (change === 'added') out.push('new file mode 100644');
    if (change === 'deleted') out.push('deleted file mode 100644');

    const a = toLines(before[path]);
    const b = toLines(after[path]);

    if (a === null || b === null) {
      skipped.push(path);
      out.push(`Binary files ${change === 'added' ? '/dev/null' : `a/${path}`} and ${change === 'deleted' ? '/dev/null' : `b/${path}`} differ`);
      continue;
    }

    const hunks = buildHunks(editScript(a, b));

    if (hunks.length === 0) continue;

    out.push(change === 'added' ? '--- /dev/null' : `--- a/${path}`, change === 'deleted' ? '+++ /dev/null' : `+++ b/${path}`);

    for (const hunk of hunks) out.push(hunk.header, ...hunk.lines);
  }

  return { patch: out.length ? `${out.join('\n')}\n` : '', skipped };
}

export function buildPatch(result: Uint8Array, source: Uint8Array): string {
  return buildPatchResult(result, source).patch;
}
