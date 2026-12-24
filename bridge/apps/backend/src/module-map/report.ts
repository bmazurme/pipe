// `npm run modules:report -w backend` — one table of the module map: ring, size, controllers' route prefixes, background tasks, entities.
// Read-only; it is the list CORE-SPLIT S1 needs for the reverse proxy's path rules and for the daemons that must run in one process only.
import { join } from 'path';

import { CORE_ENTITIES } from '../config/entities.core';
import { INTERACTIVE_ENTITIES } from '../config/entities.interactive';
import { SATELLITE_ENTITIES } from '../config/entities.satellite';
import { MODULE_RINGS, RING_ORDER } from './rings';
import { sourceFiles, upwardImports } from './scan';

const SRC = join(__dirname, '..');
const ENTITY_FILE = /\.entity\.ts$/;
const CONTROLLER = /@Controller\(\s*(?:['"]([^'"]*)['"])?\s*[,)]/g;
// What makes code run on its own, without a request: it must run in exactly one process once the app is split.
const DAEMON =
  /@Cron\(|@Interval\(|@Timeout\(|\bsetInterval\(|\bOnApplicationBootstrap\b|\bOnModuleInit\b/;

const files = sourceFiles(SRC);
const rows = Object.keys(MODULE_RINGS)
  .sort(
    (a, b) =>
      RING_ORDER[MODULE_RINGS[a]] - RING_ORDER[MODULE_RINGS[b]] ||
      a.localeCompare(b),
  )
  .map((name) => {
    const own = files.filter((file) => file.path.startsWith(`${name}/`));
    const prefixes = new Set<string>();

    for (const file of own)
      for (const match of file.text.matchAll(CONTROLLER))
        prefixes.add(`/${(match[1] ?? '').replace(/^\//, '')}`);

    return {
      name,
      ring: MODULE_RINGS[name],
      lines: own.reduce((sum, file) => sum + file.text.split('\n').length, 0),
      prefixes: [...prefixes].sort(),
      daemons: own.filter((file) => DAEMON.test(file.text)).length,
      entities: own.filter((file) => ENTITY_FILE.test(file.path)).length,
    };
  });

console.log(
  '| module | ring | lines | route prefixes | daemon files | entities |',
);
console.log('|---|---|---:|---|---:|---:|');

for (const row of rows)
  console.log(
    `| ${row.name} | ${row.ring} | ${row.lines} | ${row.prefixes.join(' ') || '—'} | ${row.daemons} | ${row.entities} |`,
  );

const totals = (ring: string) =>
  rows
    .filter((row) => row.ring === ring)
    .reduce((sum, row) => sum + row.lines, 0);

console.log(
  `\ncore ${totals('core')} lines, interactive ${totals('interactive')}, satellite ${totals('satellite')}`,
);
console.log(
  `entity lists: core ${CORE_ENTITIES.length}, interactive ${INTERACTIVE_ENTITIES.length}, satellite ${SATELLITE_ENTITIES.length}`,
);
console.log(
  `imports pointing up (known exceptions): ${
    upwardImports(SRC)
      .map((edge) => `${edge.from} -> ${edge.to}`)
      .join(', ') || 'none'
  }`,
);
