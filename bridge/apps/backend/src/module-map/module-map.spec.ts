import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { ENTITIES } from '../config/entities';
import { CORE_ENTITIES } from '../config/entities.core';
import { SATELLITE_ENTITIES } from '../config/entities.satellite';
import {
  KNOWN_UPWARD_IMPORTS,
  MODULE_RINGS,
  RING_ORDER,
  SHARED_DIRS,
} from './rings';
import {
  sharedImportingModules,
  sourceFiles,
  topLevelDirs,
  upwardImports,
} from './scan';

const SRC = join(__dirname, '..');

describe('module map', () => {
  it('has a ring for every module directory and none for a missing one', () => {
    const dirs = topLevelDirs(SRC);
    const known = new Set([...Object.keys(MODULE_RINGS), ...SHARED_DIRS]);

    expect(dirs.filter((dir) => !known.has(dir))).toEqual([]);
    expect([...known].filter((name) => !dirs.includes(name))).toEqual([]);
  });

  it('keeps a directory either a module or shared, never both', () => {
    expect(SHARED_DIRS.filter((dir) => dir in MODULE_RINGS)).toEqual([]);
  });

  it('reads the sources (the checks below are not vacuous)', () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(200);
    // There is no real upward import left (decisions D2–D4), so the scanner is proven on a tiny tree with one: a core module importing a satellite.
    const tree = mkdtempSync(join(tmpdir(), 'module-map-'));

    try {
      mkdirSync(join(tree, 'auth'));
      mkdirSync(join(tree, 'vector'));
      writeFileSync(join(tree, 'vector', 'v.ts'), 'export const v = 1;\n');
      writeFileSync(
        join(tree, 'auth', 'a.ts'),
        "import { v } from '../vector/v';\nexport const a = v;\n",
      );

      expect(
        upwardImports(tree).map((edge) => `${edge.from} -> ${edge.to}`),
      ).toEqual(['auth -> vector']);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  // A lower ring must not depend on a higher one. The exceptions that exist today are listed in rings.ts; the list may only shrink.
  it('has no import from a lower ring up to a higher one except the known ones', () => {
    const found = upwardImports(SRC)
      .map((edge) => `${edge.from} -> ${edge.to}`)
      .sort();

    expect(found).toEqual([...KNOWN_UPWARD_IMPORTS].sort());
  });

  it('lists only known imports that point up', () => {
    for (const pair of KNOWN_UPWARD_IMPORTS) {
      const [from, to] = pair.split(' -> ');

      expect(MODULE_RINGS[from]).toBeDefined();
      expect(MODULE_RINGS[to]).toBeDefined();
      expect(RING_ORDER[MODULE_RINGS[to]]).toBeGreaterThan(
        RING_ORDER[MODULE_RINGS[from]],
      );
    }
  });

  it('keeps shared directories free of feature modules (composition files aside)', () => {
    expect(
      sharedImportingModules(SRC).map((edge) => `${edge.from} -> ${edge.to}`),
    ).toEqual([]);
  });
});

describe('entity lists by ring', () => {
  it('put together give exactly ENTITIES, each entity once', () => {
    const parts = [...CORE_ENTITIES, ...SATELLITE_ENTITIES];

    expect(parts).toEqual(ENTITIES);
    expect(new Set(parts).size).toBe(parts.length);
  });

  // The files' own imports are the proof of which ring an entity is in: module-map.spec.ts above treats each list file as code of its ring
  // (FILE_RING_OVERRIDES), so a satellite's entity added to the core list would be an import upwards and fail there. These two keep the lists
  // from being emptied by mistake.
  it('keeps the core list non-empty and its key entities in it', () => {
    const names = CORE_ENTITIES.map((entity) => entity.name);

    expect(names).toEqual(
      expect.arrayContaining(['User', 'Job', 'StoredFile', 'Session']),
    );
  });

  it('keeps satellite entities out of the core list', () => {
    const names = CORE_ENTITIES.map((entity) => entity.name);

    expect(names).not.toEqual(expect.arrayContaining(['VectorSettings']));
    expect(names).not.toContain('ImproveRun');
  });
});
