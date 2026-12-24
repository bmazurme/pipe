import { readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join, relative, resolve, sep } from 'path';

import {
  COMPOSITION_FILES,
  FILE_RING_OVERRIDES,
  MODULE_RINGS,
  RING_ORDER,
  SHARED_DIRS,
  type Ring,
} from './rings';

// A relative specifier in `from '…'`, `import('…')` and `export … from '…'`.
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*)['"](\.{1,2}\/[^'"]*)['"]/g;

export interface SourceFile {
  /** Path from src/, with `/` separators. */
  path: string;
  text: string;
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);

    if (statSync(full).isDirectory()) walk(full, out);
    else if (
      name.endsWith('.ts') &&
      !name.endsWith('.spec.ts') &&
      !name.endsWith('.d.ts')
    )
      out.push(full);
  }
}

/** Production sources of src/ (no tests, no declaration files). */
export function sourceFiles(srcDir: string): SourceFile[] {
  const files: string[] = [];

  walk(srcDir, files);

  return files.map((full) => ({
    path: relative(srcDir, full).split(sep).join('/'),
    text: readFileSync(full, 'utf8'),
  }));
}

/** The directories of src/ (one level), i.e. every module and shared directory. */
export function topLevelDirs(srcDir: string): string[] {
  return readdirSync(srcDir).filter((name) =>
    statSync(join(srcDir, name)).isDirectory(),
  );
}

/** Which top-level directory of src/ each relative import of `file` lands in (own directory included; a root file lands in none). */
export function importedDirs(file: SourceFile, srcDir: string): string[] {
  const dirs = new Set(topLevelDirs(srcDir));
  const found = new Set<string>();

  for (const match of file.text.matchAll(IMPORT)) {
    const target = relative(
      srcDir,
      resolve(dirname(join(srcDir, file.path)), match[1]),
    )
      .split(sep)
      .join('/');
    const first = target.split('/')[0];

    if (dirs.has(first)) found.add(first);
  }

  return [...found];
}

/** The ring a file's own code belongs to; undefined for shared and root files. */
export function ringOfFile(path: string): Ring | undefined {
  const override = FILE_RING_OVERRIDES[path];

  if (override) return override;

  const first = path.split('/')[0];

  return MODULE_RINGS[first];
}

export interface Edge {
  from: string;
  to: string;
  files: string[];
}

function moduleOf(path: string): string | undefined {
  const first = path.split('/')[0];

  return first in MODULE_RINGS ? first : undefined;
}

/**
 * Imports that point from a lower ring up to a higher one, grouped by "importer -> imported" module. A file with a ring override stands in
 * for the ring, not for a module, so it is reported as its directory name plus the file.
 */
export function upwardImports(srcDir: string): Edge[] {
  const edges = new Map<string, Edge>();

  for (const file of sourceFiles(srcDir)) {
    const ring = ringOfFile(file.path);

    if (!ring) continue;

    for (const dir of importedDirs(file, srcDir)) {
      const target = MODULE_RINGS[dir];

      if (!target || RING_ORDER[target] <= RING_ORDER[ring]) continue;

      const from = moduleOf(file.path) ?? file.path;
      const key = `${from} -> ${dir}`;
      const edge = edges.get(key) ?? { from, to: dir, files: [] };

      edge.files.push(file.path);
      edges.set(key, edge);
    }
  }

  return [...edges.values()];
}

/** Shared (non-module) code that imports a feature module, outside the composition files — that makes a shared directory depend on a ring. */
export function sharedImportingModules(srcDir: string): Edge[] {
  const edges = new Map<string, Edge>();

  for (const file of sourceFiles(srcDir)) {
    const first = file.path.split('/')[0];

    if (!SHARED_DIRS.includes(first)) continue;

    if (
      COMPOSITION_FILES.includes(file.path) ||
      file.path in FILE_RING_OVERRIDES
    )
      continue;

    for (const dir of importedDirs(file, srcDir)) {
      if (!(dir in MODULE_RINGS)) continue;

      const key = `${first} -> ${dir}`;
      const edge = edges.get(key) ?? { from: first, to: dir, files: [] };

      edge.files.push(file.path);
      edges.set(key, edge);
    }
  }

  return [...edges.values()];
}
