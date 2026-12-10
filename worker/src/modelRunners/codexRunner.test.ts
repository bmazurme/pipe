import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CancelledError } from '../cancelled.js';
import {
  buildCodexEnv,
  codexArgs,
  CodexRunError,
  CodexStreamParser,
  runCodex,
  type CodexHandBack,
} from './codexRunner.js';

// A fake `codex` on PATH. The runner hands the CLI an allowlisted environment only, so the fake is steered by `fake.json` in its working directory:
// which events to print, whether to «refresh» the sign-in (rewrite auth.json, the way the real CLI does), what exit code to end with, or to hang.
function writeFakeCodex(dir: string): void {
  const file = path.join(dir, 'codex');
  writeFileSync(
    file,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs'); const path = require('node:path');",
      "const fake = fs.existsSync('fake.json') ? JSON.parse(fs.readFileSync('fake.json', 'utf8')) : {};",
      "const stdin = fs.readFileSync(0, 'utf8');",
      "const auth = path.join(process.env.CODEX_HOME, 'auth.json');",
      "const seen = { argv: process.argv.slice(2), stdin, auth: fs.readFileSync(auth, 'utf8'), home: process.env.CODEX_HOME, proxy: process.env.HTTPS_PROXY ?? '', bridgeKey: process.env.BRIDGE_API_KEY ?? '', openai: process.env.OPENAI_API_KEY ?? '' };",
      "fs.writeFileSync('seen.json', JSON.stringify(seen));",
      "if (fake.refresh) fs.writeFileSync(auth, JSON.stringify({ tokens: { access_token: 'a2', refresh_token: fake.refresh } }));",
      "for (const event of fake.events ?? []) console.log(typeof event === 'string' ? event : JSON.stringify(event));",
      "if (fake.stderr) process.stderr.write(fake.stderr);",
      "if (fake.hang) setInterval(() => {}, 1000); else process.exit(fake.exit ?? 0);",
      '',
    ].join('\n'),
  );
  chmodSync(file, 0o755);
}

const originalPath = process.env.PATH;
const originalRunAs = process.env.WORKER_RUN_AS;
const lease = { credentialId: 3, leaseToken: 't', authJson: JSON.stringify({ tokens: { access_token: 'a1', refresh_token: 'r1' } }) };
let cwd: string;
let scratch: string;
let released: CodexHandBack[];

beforeEach(() => {
  const bin = mkdtempSync(path.join(tmpdir(), 'codex-bin-'));
  writeFakeCodex(bin);
  process.env.PATH = `${bin}:${originalPath}`;
  delete process.env.WORKER_RUN_AS;
  cwd = mkdtempSync(path.join(tmpdir(), 'codex-cwd-'));
  scratch = mkdtempSync(path.join(tmpdir(), 'codex-scratch-'));
  released = [];
});

afterEach(() => {
  process.env.PATH = originalPath;
  if (originalRunAs === undefined) delete process.env.WORKER_RUN_AS;
  else process.env.WORKER_RUN_AS = originalRunAs;
});

const fake = (value: object) => writeFileSync(path.join(cwd, 'fake.json'), JSON.stringify(value));
const seen = () => JSON.parse(readFileSync(path.join(cwd, 'seen.json'), 'utf8'));
const run = (over: Partial<Parameters<typeof runCodex>[0]> = {}) =>
  runCodex({
    cwd,
    prompt: 'do the task',
    lease,
    scratchDir: scratch,
    sandbox: 'danger-full-access',
    onOutput: () => {},
    proxyUrl: 'http://127.0.0.1:18080',
    release: async (handBack) => {
      released.push(handBack);
    },
    ...over,
  });

describe('runCodex', () => {
  it('runs `codex exec` with the prompt on stdin and the leased sign-in in a CODEX_HOME of its own, through the proxy', async () => {
    fake({ events: [{ type: 'item.completed', item: { id: '1', type: 'agent_message', text: 'готово' } }] });
    const result = await run();
    const s = seen();

    assert.equal(result.exitCode, 0);
    assert.equal(result.output, 'готово');
    assert.equal(result.failure, null);
    assert.equal(s.stdin, 'do the task');
    assert.equal(s.auth, lease.authJson);
    assert.equal(s.proxy, 'http://127.0.0.1:18080');
    assert.deepEqual(s.argv, codexArgs('danger-full-access'));
  });

  it('never gives the CLI the worker key or provider keys', async () => {
    process.env.BRIDGE_API_KEY = 'brw_secret';
    process.env.OPENAI_API_KEY = 'sk-secret';
    try {
      fake({});
      await run();
      assert.equal(seen().bridgeKey, '');
      assert.equal(seen().openai, '');
    } finally {
      delete process.env.BRIDGE_API_KEY;
      delete process.env.OPENAI_API_KEY;
    }
  });

  it('hands back the sign-in the CLI refreshed, exactly once, and removes its CODEX_HOME', async () => {
    fake({ refresh: 'r2' });
    await run();

    assert.equal(released.length, 1);
    assert.equal(JSON.parse(released[0].authJson!).tokens.refresh_token, 'r2');
    assert.equal(released[0].failure, null);
    assert.equal(existsSync(seen().home), false);
    assert.deepEqual(readdirSync(scratch), []);
  });

  it('hands back nothing new when the CLI left the sign-in as it was', async () => {
    fake({});
    await run();

    assert.equal(released[0].authJson, null);
  });

  it('reports the CLI’s own reason when the turn fails, and hands it back with the sign-in', async () => {
    const reason = 'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.';
    fake({ events: [{ type: 'turn.failed', error: { message: reason } }], exit: 1 });
    const result = await run();

    assert.equal(result.exitCode, 1);
    assert.equal(result.failure, reason);
    assert.equal(released[0].failure, reason);
  });

  it('falls back to the last stderr line when there is no event saying why', async () => {
    fake({ stderr: 'warning\nERROR: unexpected status 401 Unauthorized\n', exit: 1 });
    const result = await run();

    assert.equal(result.failure, 'ERROR: unexpected status 401 Unauthorized');
  });

  it('a run past its time limit is a CodexRunError, and the sign-in still goes back', async () => {
    fake({ hang: true, refresh: 'r3' });
    await assert.rejects(run({ timeoutMs: 400, killGraceMs: 100 }), CodexRunError);

    assert.equal(released.length, 1);
    assert.equal(JSON.parse(released[0].authJson!).tokens.refresh_token, 'r3');
  });

  it('a stop asked for before the start runs nothing and releases nothing (the caller does)', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(run({ signal: controller.signal }), CancelledError);
    assert.equal(released.length, 0);
  });

  it('a stop while it runs is a CancelledError, and the sign-in goes back', async () => {
    fake({ hang: true });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    await assert.rejects(run({ signal: controller.signal, killGraceMs: 100 }), CancelledError);
    assert.equal(released.length, 1);
  });

  it('a missing CLI says so, and the sign-in goes back', async () => {
    process.env.PATH = '/nonexistent';
    await assert.rejects(run(), /"codex" binary not found/);
    assert.equal(released.length, 1);
  });
});

describe('CodexStreamParser', () => {
  it('keeps the last agent message, logs commands and file changes, counts tokens, and survives lines that are not events', () => {
    const log: string[] = [];
    const texts: string[] = [];
    const parser = new CodexStreamParser((text) => log.push(text), (text) => texts.push(text));

    parser.push('{"type":"thread.started","thread_id":"x"}\nnot json\n');
    parser.push('{"type":"item.completed","item":{"id":"1","type":"command_execution","command":"npm test","exit_code":0}}\n');
    parser.push('{"type":"item.completed","item":{"id":"2","type":"file_change","changes":[{"path":"a.ts","kind":"update"}]}}\n{"type":"item.completed","item":{"id":"3","type":"agent_message","text":"first"}}\n');
    parser.push('{"type":"item.completed","item":{"id":"4","type":"agent_message","text":"last"}}');
    parser.push('\n{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}');
    parser.end();

    assert.equal(parser.finalText, 'last');
    assert.deepEqual(texts, ['first', 'last']);
    assert.deepEqual(parser.usage, { input: 10, output: 5 });
    assert.ok(log.includes('not json\n'));
    assert.ok(log.includes('$ npm test (exit 0)\n'));
    assert.ok(log.includes('update a.ts\n'));
  });

  it('takes the reason from an error event too', () => {
    const parser = new CodexStreamParser(() => {});
    parser.push('{"type":"error","message":"stream disconnected"}\n');
    assert.equal(parser.failure, 'stream disconnected');
  });
});

describe('buildCodexEnv', () => {
  it('sets CODEX_HOME and the proxy, and keeps out every secret of the worker', () => {
    const env = buildCodexEnv(
      { PATH: '/bin', HOME: '/home/w', BRIDGE_API_KEY: 'k', OPENAI_API_KEY: 'o', CODEX_API_KEY: 'c', CLAUDE_CODE_OAUTH_TOKEN: 't', SECRET_FILE: '/x', NODE_OPTIONS: '--x' },
      '/tmp/h',
      'http://p:1',
    );
    assert.equal(env.CODEX_HOME, '/tmp/h');
    assert.equal(env.HTTPS_PROXY, 'http://p:1');
    for (const key of ['BRIDGE_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'SECRET_FILE', 'NODE_OPTIONS']) assert.equal(env[key], undefined, key);
  });
});
