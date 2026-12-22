// Preloaded by the test scripts (`node --import ./dist/testHome.js --test ...`):
// points SYNC_HOME at a fresh temp dir before any test module imports paths.js,
// so tests never touch a developer's real sync state files.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const home = mkdtempSync(path.join(tmpdir(), 'sync-home-'));
process.env.SYNC_HOME = home;
process.on('exit', () => rmSync(home, { recursive: true, force: true }));
