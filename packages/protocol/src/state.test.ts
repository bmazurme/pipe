import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  agentRunnerStateSchema,
  gitlabWorkerStateSchema,
  parseState,
  subscriptionStateSchema,
  syncStatePaths,
  syncStateSchema,
} from './state.js';

describe('syncStateSchema', () => {
  it('accepts a valid record of project -> lastHash', () => {
    const result = parseState(syncStateSchema, { foo: { lastHash: 'abc123' } });
    assert.ok('value' in result);
  });

  it('rejects a missing lastHash', () => {
    const result = parseState(syncStateSchema, { foo: {} });
    assert.ok('error' in result);
  });

  // IMPROVEMENTS_HARNESS.md 6.4 — optional so an entry written before this
  // field existed still parses.
  it('accepts an entry with lastSyncedAt, and one without it', () => {
    const withTimestamp = parseState(syncStateSchema, { foo: { lastHash: 'abc123', lastSyncedAt: '2026-10-05T00:00:00.000Z' } });
    assert.ok('value' in withTimestamp);

    const withoutTimestamp = parseState(syncStateSchema, { foo: { lastHash: 'abc123' } });
    assert.ok('value' in withoutTimestamp);
  });
});

describe('agentRunnerStateSchema', () => {
  it('accepts a valid entry', () => {
    const result = parseState(agentRunnerStateSchema, { '402:6': { lastOwnOutputHash: 'deadbeef' } });
    assert.ok('value' in result);
  });

  it('rejects a wrong-typed field', () => {
    const result = parseState(agentRunnerStateSchema, { '402:6': { lastOwnOutputHash: 123 } });
    assert.ok('error' in result);
  });
});

describe('gitlabWorkerStateSchema', () => {
  it('accepts a valid entry', () => {
    const result = parseState(gitlabWorkerStateSchema, {
      '402:6': { pushedAt: '2026-10-04T00:00:00.000Z', filename: '402-6.subscription.zip' },
    });
    assert.ok('value' in result);
  });

  it('rejects an entry missing filename', () => {
    const result = parseState(gitlabWorkerStateSchema, { '402:6': { pushedAt: '2026-10-04T00:00:00.000Z' } });
    assert.ok('error' in result);
  });
});

describe('subscriptionStateSchema', () => {
  it('accepts a minimal init entry', () => {
    const result = parseState(subscriptionStateSchema, { '402:6': { step: 'init' } });
    assert.ok('value' in result);
  });

  it('accepts a full manual entry', () => {
    const result = parseState(subscriptionStateSchema, {
      '173:m-mup3r0x2': {
        step: 'pushed',
        branch: 'user-04.10.2026-m-mup3r0x2',
        pushedAt: '2026-10-04T00:00:00.000Z',
        manual: true,
        title: 'Test issue',
        projectId: 173,
      },
    });
    assert.ok('value' in result);
  });

  it('keeps what a migration task adds: its kind, and how many files the last Pull wrote', () => {
    const result = parseState(subscriptionStateSchema, {
      '4000000001:m-mup3r0x2': { step: 'pulled', manual: true, kind: 'migration', title: 'Миграция: Orders', projectId: 4000000001, pulledFiles: 7 },
    });

    assert.ok('value' in result);
    assert.deepEqual(result.value['4000000001:m-mup3r0x2'], {
      step: 'pulled',
      manual: true,
      kind: 'migration',
      title: 'Миграция: Orders',
      projectId: 4000000001,
      pulledFiles: 7,
    });
  });

  it('rejects a kind it does not know', () => {
    assert.ok('error' in parseState(subscriptionStateSchema, { '1:m-x': { step: 'init', kind: 'other' } }));
  });

  it('rejects an invalid step value', () => {
    const result = parseState(subscriptionStateSchema, { '402:6': { step: 'bogus' } });
    assert.ok('error' in result);
  });

  it('rejects a missing step', () => {
    const result = parseState(subscriptionStateSchema, { '402:6': { branch: 'x' } });
    assert.ok('error' in result);
  });
});

describe('parseState', () => {
  it("returns an error, not a throw, for data that isn't even an object", () => {
    const result = parseState(syncStateSchema, 'not an object');
    assert.ok('error' in result);
  });
});

describe('syncStatePaths', () => {
  it('puts every file in the sync root without SYNC_HOME', () => {
    const p = syncStatePaths('/repo/sync', {});
    assert.deepEqual(p, {
      config: '/repo/sync/sync.config.json',
      credentials: '/repo/sync/.sync-credentials.json',
      state: '/repo/sync/.sync-state.json',
      agentState: '/repo/sync/.sync-agent-state.json',
      gitlabWorkerState: '/repo/sync/.gitlab-worker-state.json',
      agentWorkDir: '/repo/sync/.agent-work',
    });
  });

  it('relocates everything to SYNC_HOME', () => {
    const p = syncStatePaths('/repo/sync', { SYNC_HOME: '/data/sync' });
    assert.equal(p.state, '/data/sync/.sync-state.json');
    assert.equal(p.credentials, '/data/sync/.sync-credentials.json');
    assert.equal(p.agentWorkDir, '/data/sync/.agent-work');
  });

  it('resolves a relative SYNC_HOME against the cwd', () => {
    const p = syncStatePaths('/repo/sync', { SYNC_HOME: 'rel/dir' });
    assert.equal(p.config, path.resolve('rel/dir', 'sync.config.json'));
  });
});
