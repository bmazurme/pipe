import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CHAT_ACTIONS_INSTRUCTION } from './chatActions.js';
import { codexChat } from './codexChat.js';

// A fake `codex` on PATH. The turn directory is private to a turn and removed afterwards, so the fake reads its steering (`fake.json`) from and writes
// what it saw (`seen.json`) to a fixed directory instead of its working directory.
function writeFakeCodex(bin: string, state: string): void {
  const file = path.join(bin, 'codex');
  writeFileSync(
    file,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs'); const path = require('node:path');",
      `const state = ${JSON.stringify(state)};`,
      "const fake = JSON.parse(fs.readFileSync(path.join(state, 'fake.json'), 'utf8'));",
      "const stdin = fs.readFileSync(0, 'utf8');",
      "fs.writeFileSync(path.join(state, 'seen.json'), JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd() }));",
      "for (const event of fake.events ?? []) console.log(JSON.stringify(event));",
      'if (fake.stderr) process.stderr.write(fake.stderr);',
      'process.exit(fake.exit ?? 0);',
      '',
    ].join('\n'),
  );
  chmodSync(file, 0o755);
}

const originalPath = process.env.PATH;
const originalRunAs = process.env.WORKER_RUN_AS;
const lease = { credentialId: 3, leaseToken: 't', authJson: JSON.stringify({ tokens: { access_token: 'a1', refresh_token: 'r1' } }) };
const history = [
  { role: 'user' as const, content: 'first question' },
  { role: 'assistant' as const, content: 'first answer' },
  { role: 'user' as const, content: 'the last user message' },
];
let state: string;
let workDir: string;

beforeEach(() => {
  const bin = mkdtempSync(path.join(tmpdir(), 'codex-chat-bin-'));
  state = mkdtempSync(path.join(tmpdir(), 'codex-chat-state-'));
  workDir = mkdtempSync(path.join(tmpdir(), 'codex-chat-work-'));
  writeFakeCodex(bin, state);
  process.env.PATH = `${bin}:${originalPath}`;
  delete process.env.WORKER_RUN_AS;
});

afterEach(() => {
  process.env.PATH = originalPath;
  if (originalRunAs === undefined) delete process.env.WORKER_RUN_AS;
  else process.env.WORKER_RUN_AS = originalRunAs;
});

const fake = (value: object) => writeFileSync(path.join(state, 'fake.json'), JSON.stringify(value));
const seen = () => JSON.parse(readFileSync(path.join(state, 'seen.json'), 'utf8')) as { argv: string[]; stdin: string; cwd: string };
const reply = (text: string) => ({ type: 'item.completed', item: { id: '1', type: 'agent_message', text } });
const chat = (options: Parameters<typeof codexChat>[4] = {}) =>
  codexChat(history, lease, workDir, async () => {}, { proxyUrl: 'http://127.0.0.1:18080', ...options });
const leftovers = () => readdirSync(workDir).filter((name) => name.startsWith('chat-'));

describe('codexChat', () => {
  it('returns the trimmed reply, in a read-only sandbox, with the conversation on stdin', async () => {
    fake({ events: [reply('  the answer \n')] });

    const result = await chat();
    const s = seen();

    assert.deepEqual(result, { text: 'the answer', reasoning: null });
    assert.equal(s.argv[s.argv.indexOf('--sandbox') + 1], 'read-only');
    assert.ok(!s.argv.includes('danger-full-access'));
    assert.match(s.stdin, /User: the last user message/);
    assert.ok(s.stdin.indexOf('the last user message') > s.stdin.indexOf('first answer'));
    assert.ok(path.basename(s.cwd).startsWith('chat-'));
  });

  it('rejects with the failure of a non-zero exit', async () => {
    fake({ exit: 2, stderr: 'boom: not signed in\n' });

    await assert.rejects(chat(), /boom: not signed in/);
  });

  it('still resolves when onProgress throws or rejects', async () => {
    fake({ events: [reply('fine')] });
    let calls = 0;

    const thrown = await chat({
      onProgress: () => {
        calls += 1;
        throw new Error('progress sink broke');
      },
    });
    const rejected = await chat({
      onProgress: async () => {
        calls += 1;
        throw new Error('progress sink rejected');
      },
    });

    assert.equal(thrown.text, 'fine');
    assert.equal(rejected.text, 'fine');
    assert.ok(calls >= 2);
  });

  it('removes its turn directory after a success and after a failure', async () => {
    fake({ events: [reply('ok')] });
    await chat();
    assert.deepEqual(leftovers(), []);

    fake({ exit: 1, stderr: 'nope\n' });
    await assert.rejects(chat(), /nope/);
    assert.deepEqual(leftovers(), []);
  });

  it('leaves out the chat-actions instruction when toolless', async () => {
    fake({ events: [reply('ok')] });

    await chat();
    assert.ok(seen().stdin.includes(CHAT_ACTIONS_INSTRUCTION));

    await chat({ toolless: true });
    assert.ok(!seen().stdin.includes(CHAT_ACTIONS_INSTRUCTION));
  });
});
