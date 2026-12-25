import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('throws a clear error when BRIDGE_API_URL is missing', () => {
    assert.throws(() => loadConfig({ BRIDGE_API_KEY: 'x' }), /BRIDGE_API_URL/);
  });

  // A worker added in the UI has no API key in its environment at all: it enrols with a one-time code.
  it('does not require BRIDGE_API_KEY — the key is optional (legacy) and absent for an enrolled worker', () => {
    const config = loadConfig({ BRIDGE_API_URL: 'http://x' });
    assert.equal(config.bridgeApiKey, undefined);
    assert.equal(config.enrollCode, undefined);
  });

  it('reads the optional personal API key and the one-time enrollment code, trimmed, blank = unset', () => {
    const config = loadConfig({
      BRIDGE_API_URL: 'http://x',
      BRIDGE_API_KEY: ' brk_k ',
      WORKER_ENROLL_CODE: '  brn_code  ',
    });
    assert.equal(config.bridgeApiKey, 'brk_k');
    assert.equal(config.enrollCode, 'brn_code');

    const blank = loadConfig({ BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: '  ', WORKER_ENROLL_CODE: '' });
    assert.equal(blank.bridgeApiKey, undefined);
    assert.equal(blank.enrollCode, undefined);
  });

  it('keeps the key in a state directory of its own, apart from the per-job work directory', () => {
    const config = loadConfig({ BRIDGE_API_URL: 'http://x' });
    assert.ok(config.stateDir.endsWith('.worker-state'));
    assert.notEqual(config.stateDir, config.workDir);
    assert.equal(loadConfig({ BRIDGE_API_URL: 'http://x', WORKER_STATE_DIR: '/state' }).stateDir, '/state');
  });

  it('strips a trailing slash from the bridge URL', () => {
    const config = loadConfig({ BRIDGE_API_URL: 'http://x/', BRIDGE_API_KEY: 'k' });
    assert.equal(config.bridgeApiUrl, 'http://x');
  });

  it('applies sensible defaults for the optional settings', () => {
    const config = loadConfig({ BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' });
    assert.equal(config.pollIntervalSec, 10);
    assert.ok(config.workerName.length > 0);
    assert.ok(config.workDir.endsWith('.worker-work'));
  });

  for (const bad of ['abc', '10s', '0', '-3', '']) {
    it(`rejects POLL_INTERVAL_SEC=${JSON.stringify(bad)}`, () => {
      assert.throws(
        () => loadConfig({ BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k', POLL_INTERVAL_SEC: bad }),
        /POLL_INTERVAL_SEC must be a positive number/,
      );
    });
  }

  it('defaults WORKER_JOB_TIMEOUT_SEC to 30 minutes and honors an override', () => {
    const base = { BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' };
    assert.equal(loadConfig(base).jobTimeoutSec, 1800);
    assert.equal(loadConfig({ ...base, WORKER_JOB_TIMEOUT_SEC: '60' }).jobTimeoutSec, 60);
  });

  for (const bad of ['abc', '0', '-5']) {
    it(`rejects WORKER_JOB_TIMEOUT_SEC=${JSON.stringify(bad)}`, () => {
      assert.throws(
        () => loadConfig({ BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k', WORKER_JOB_TIMEOUT_SEC: bad }),
        /WORKER_JOB_TIMEOUT_SEC must be a positive number/,
      );
    });
  }

  it('reads chat tools by default (A11), and parses the level', () => {
    const base = { BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' };

    assert.equal(loadConfig(base).chatTools, 'read');
    assert.equal(loadConfig({ ...base, WORKER_CHAT_TOOLS: 'off' }).chatTools, 'off');
    assert.equal(loadConfig({ ...base, WORKER_CHAT_TOOLS: 'read' }).chatTools, 'read');
    assert.equal(loadConfig({ ...base, WORKER_CHAT_TOOLS: 'WRITE' }).chatTools, 'write');
    assert.throws(() => loadConfig({ ...base, WORKER_CHAT_TOOLS: 'yes' }), /WORKER_CHAT_TOOLS must be/);
  });

  it('honors overrides for the optional settings', () => {
    const config = loadConfig({
      BRIDGE_API_URL: 'http://x',
      BRIDGE_API_KEY: 'k',
      POLL_INTERVAL_SEC: '5',
      WORKER_NAME: 'my-worker',
      WORKER_WORK_DIR: '/tmp/custom',
    });
    assert.equal(config.pollIntervalSec, 5);
    assert.equal(config.workerName, 'my-worker');
    assert.equal(config.workDir, '/tmp/custom');
  });
});

describe('WORKER_CHAT_TIMEOUT_SEC', () => {
  const base = { BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' };

  it('defaults to 10 minutes and honors an override', () => {
    assert.equal(loadConfig(base).chatTimeoutSec, 600);
    assert.equal(loadConfig({ ...base, WORKER_CHAT_TIMEOUT_SEC: '90' }).chatTimeoutSec, 90);
  });

  for (const bad of ['abc', '0', '-5']) {
    it(`rejects WORKER_CHAT_TIMEOUT_SEC=${JSON.stringify(bad)}`, () => {
      assert.throws(() => loadConfig({ ...base, WORKER_CHAT_TIMEOUT_SEC: bad }), /WORKER_CHAT_TIMEOUT_SEC must be a positive number/);
    });
  }
});

describe('WORKER_IDLE_TIMEOUT_SEC', () => {
  const base = { BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' };

  it('defaults to 900, honors an override, and 0 disables', () => {
    assert.equal(loadConfig(base).idleTimeoutSec, 900);
    assert.equal(loadConfig({ ...base, WORKER_IDLE_TIMEOUT_SEC: '60' }).idleTimeoutSec, 60);
    assert.equal(loadConfig({ ...base, WORKER_IDLE_TIMEOUT_SEC: '0' }).idleTimeoutSec, 0);
  });

  it('rejects a negative or non-numeric value', () => {
    assert.throws(() => loadConfig({ ...base, WORKER_IDLE_TIMEOUT_SEC: '-1' }), /WORKER_IDLE_TIMEOUT_SEC/);
    assert.throws(() => loadConfig({ ...base, WORKER_IDLE_TIMEOUT_SEC: 'abc' }), /WORKER_IDLE_TIMEOUT_SEC/);
  });
});

describe('WORKER_SHUTDOWN_GRACE_SEC', () => {
  const base = { BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' };

  it('defaults to 0 when unset or blank, and honors a value', () => {
    assert.equal(loadConfig(base).shutdownGraceSec, 0);
    assert.equal(loadConfig({ ...base, WORKER_SHUTDOWN_GRACE_SEC: '' }).shutdownGraceSec, 0);
    assert.equal(loadConfig({ ...base, WORKER_SHUTDOWN_GRACE_SEC: '  ' }).shutdownGraceSec, 0);
    assert.equal(loadConfig({ ...base, WORKER_SHUTDOWN_GRACE_SEC: '840' }).shutdownGraceSec, 840);
    assert.equal(loadConfig({ ...base, WORKER_SHUTDOWN_GRACE_SEC: '0' }).shutdownGraceSec, 0);
  });

  it('rejects a negative or non-numeric value', () => {
    assert.throws(() => loadConfig({ ...base, WORKER_SHUTDOWN_GRACE_SEC: '-1' }), /WORKER_SHUTDOWN_GRACE_SEC/);
    assert.throws(() => loadConfig({ ...base, WORKER_SHUTDOWN_GRACE_SEC: 'abc' }), /WORKER_SHUTDOWN_GRACE_SEC/);
  });
});

describe('WORKER_VERIFY', () => {
  const base = { BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' };

  it('is on when unset', () => {
    assert.equal(loadConfig(base).verify, true);
  });

  for (const off of ['off', '0', 'false', 'no', ' OFF ']) {
    it(`turns verification off for WORKER_VERIFY=${JSON.stringify(off)}`, () => {
      assert.equal(loadConfig({ ...base, WORKER_VERIFY: off }).verify, false);
    });
  }

  for (const on of ['on', '1']) {
    it(`keeps verification on for WORKER_VERIFY=${JSON.stringify(on)}`, () => {
      assert.equal(loadConfig({ ...base, WORKER_VERIFY: on }).verify, true);
    });
  }
});

describe('WORKER_VERIFY_TIMEOUT_SEC', () => {
  const base = { BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' };

  it('defaults to 1500 and honors an override', () => {
    assert.equal(loadConfig(base).verifyTimeoutSec, 1500);
    assert.equal(loadConfig({ ...base, WORKER_VERIFY_TIMEOUT_SEC: '60' }).verifyTimeoutSec, 60);
  });

  for (const bad of ['0', '-5', 'x']) {
    it(`rejects WORKER_VERIFY_TIMEOUT_SEC=${JSON.stringify(bad)}`, () => {
      assert.throws(
        () => loadConfig({ ...base, WORKER_VERIFY_TIMEOUT_SEC: bad }),
        /WORKER_VERIFY_TIMEOUT_SEC must be a positive/,
      );
    });
  }
});

describe('WORKER_RUN_AS', () => {
  const base = { BRIDGE_API_URL: 'http://x', BRIDGE_API_KEY: 'k' };

  it('is undefined when unset or blank, and trimmed otherwise', () => {
    assert.equal(loadConfig(base).runAs, undefined);
    assert.equal(loadConfig({ ...base, WORKER_RUN_AS: '' }).runAs, undefined);
    assert.equal(loadConfig({ ...base, WORKER_RUN_AS: '  ' }).runAs, undefined);
    assert.equal(loadConfig({ ...base, WORKER_RUN_AS: ' pipe-runner ' }).runAs, 'pipe-runner');
  });
});
