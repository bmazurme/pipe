import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const fresh = (spec: string): string => `${spec}?syncHome`;

// DEFAULT_* paths are computed at import time, so import fresh copies (query
// string defeats the module cache) while SYNC_HOME points at a temp dir.
describe('SYNC_HOME', () => {
  it('is honoured by collect, bridgeLive and gitlabLive defaults', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'harness-sync-home-'));
    const previous = process.env.SYNC_HOME;
    try {
      writeFileSync(path.join(dir, '.sync-state.json'), JSON.stringify({ '7:42': { lastHash: 'abc' } }));
      writeFileSync(path.join(dir, '.sync-credentials.json'), JSON.stringify({ apiKey: 'k', token: 't' }));
      writeFileSync(
        path.join(dir, 'sync.config.json'),
        JSON.stringify({ bridge: { apiUrl: 'http://bridge.test' }, gitlab: { apiUrl: 'http://gl.test' } }),
      );
      process.env.SYNC_HOME = dir;

      const collect = (await import(fresh('./collect.js'))) as typeof import('./collect.js');
      assert.equal(collect.DEFAULT_PATHS.syncState, path.join(dir, '.sync-state.json'));
      const data = collect.collectReportData(collect.DEFAULT_PATHS);
      assert.equal(data.syncState['7:42']?.lastHash, 'abc');

      const bridge = (await import(fresh('./bridgeLive.js'))) as typeof import('./bridgeLive.js');
      assert.equal(bridge.DEFAULT_BRIDGE_LIVE_CONFIG_PATHS.syncCredentials, path.join(dir, '.sync-credentials.json'));
      assert.deepEqual(bridge.loadBridgeLiveConfig(), { apiUrl: 'http://bridge.test', apiKey: 'k' });

      const gitlab = (await import(fresh('./gitlabLive.js'))) as typeof import('./gitlabLive.js');
      assert.equal(gitlab.DEFAULT_GITLAB_LIVE_CONFIG_PATHS.syncCredentials, path.join(dir, '.sync-credentials.json'));
      assert.equal(gitlab.DEFAULT_GITLAB_LIVE_CONFIG_PATHS.syncConfig, path.join(dir, 'sync.config.json'));
    } finally {
      if (previous === undefined) delete process.env.SYNC_HOME;
      else process.env.SYNC_HOME = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
