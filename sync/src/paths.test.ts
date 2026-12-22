import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

async function load(home: string | undefined) {
  const saved = process.env.SYNC_HOME;
  if (home === undefined) delete process.env.SYNC_HOME;
  else process.env.SYNC_HOME = home;
  try {
    return await import(`./paths.js?home=${encodeURIComponent(String(home))}-${Math.random()}`);
  } finally {
    if (saved === undefined) delete process.env.SYNC_HOME;
    else process.env.SYNC_HOME = saved;
  }
}

describe('paths SYNC_HOME', () => {
  it('relocates state paths but not dictionaries', async () => {
    const p = await load('/tmp/x');
    assert.equal(p.CREDENTIALS_PATH, '/tmp/x/.sync-credentials.json');
    assert.equal(p.CONFIG_PATH, '/tmp/x/sync.config.json');
    assert.equal(p.AGENT_WORK_DIR, '/tmp/x/.agent-work');
    assert.ok(!p.DICTIONARIES_DIR.startsWith('/tmp/x'));
  });

  it('keeps paths next to the CLI without SYNC_HOME', async () => {
    const p = await load(undefined);
    assert.equal(p.CREDENTIALS_PATH, path.join(path.dirname(p.DICTIONARIES_DIR), '.sync-credentials.json'));
  });
});
