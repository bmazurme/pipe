import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { fusionChat, FusionNotReachableError, fusionExportsDir } from './fusionChat.js';

describe('fusionExportsDir', () => {
  it('reads PIPE_FUSION_EXPORTS_DIR, or defaults under the home directory', () => {
    assert.equal(fusionExportsDir({ PIPE_FUSION_EXPORTS_DIR: '/x/y' } as NodeJS.ProcessEnv), '/x/y');
    assert.ok(fusionExportsDir({} as NodeJS.ProcessEnv).endsWith('pipe-fusion-exports'));
  });
});

describe('fusionChat', () => {
  const originalPath = process.env.PATH;
  const originalExportsDir = process.env.PIPE_FUSION_EXPORTS_DIR;

  after(() => {
    process.env.PATH = originalPath;
    if (originalExportsDir === undefined) delete process.env.PIPE_FUSION_EXPORTS_DIR;
    else process.env.PIPE_FUSION_EXPORTS_DIR = originalExportsDir;
  });

  // Writes argv to argvLog, and — when it sees --mcp-config — copies that file's content next to it (under the same name + ".seen")
  // BEFORE exiting, since fusionChat removes the turn directory (and the config file in it) the moment the CLI returns.
  function fakeClaude(argvLog: string): void {
    const dir = mkdtempSync(path.join(tmpdir(), 'worker-fusion-chat-cli-'));
    const script = path.join(dir, 'claude');

    writeFileSync(
      script,
      [
        '#!/usr/bin/env node',
        "const fs = require('node:fs');",
        `const argv = process.argv.slice(2);`,
        `fs.writeFileSync(${JSON.stringify(argvLog)}, argv.join('\\n'));`,
        `const i = argv.indexOf('--mcp-config');`,
        `if (i !== -1) fs.writeFileSync(${JSON.stringify(argvLog)} + '.config', fs.readFileSync(argv[i + 1], 'utf8'));`,
        "console.log(JSON.stringify({ type: 'result', result: 'ok' }));",
        '',
      ].join('\n'),
    );
    chmodSync(script, 0o755);
    process.env.PATH = `${dir}:${originalPath}`;
  }

  it('checks Fusion first, and never starts the CLI when it is not reachable', async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'worker-fusion-chat-work-'));
    let claudeRan = false;

    fakeClaude(path.join(tmpdir(), 'unused.log'));
    process.env.PATH = originalPath; // make sure a missing `claude` would be the OTHER failure, not this one

    await assert.rejects(
      fusionChat(
        [{ role: 'user', content: 'hi' }],
        'sonnet',
        work,
        undefined,
        undefined,
        undefined,
        () => {
          claudeRan = true;
        },
        null,
        undefined,
        undefined,
        async () => {
          throw new Error('Cannot reach the pipe add-in at http://127.0.0.1:9 — is Fusion 360 running with the add-in started?');
        },
      ),
      FusionNotReachableError,
    );
    assert.equal(claudeRan, false);
  });

  it('runs the CLI with an MCP config pointing at the Fusion MCP server and --strict-mcp-config, tells Fusion is reachable in the prompt', async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'worker-fusion-chat-work-'));
    const argvLog = path.join(tmpdir(), `fusion-argv-${Date.now()}.log`);
    const exportsDir = mkdtempSync(path.join(tmpdir(), 'worker-fusion-exports-'));

    fakeClaude(argvLog);
    process.env.PIPE_FUSION_EXPORTS_DIR = exportsDir;

    const reply = await fusionChat(
      [{ role: 'user', content: 'сделай куб 10 см' }],
      'opus',
      work,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => ({ version: '2.1', document: 'Untitled' }),
      '/path/to/mcpServer.js',
    );

    assert.equal(reply.text, 'ok');
    const argv = readFileSync(argvLog, 'utf8').split('\n');
    const mcpIndex = argv.indexOf('--mcp-config');

    assert.ok(mcpIndex !== -1);
    assert.ok(argv.includes('--strict-mcp-config'));
    const config = JSON.parse(readFileSync(`${argvLog}.config`, 'utf8'));

    assert.deepEqual(config.mcpServers.fusion.args, ['/path/to/mcpServer.js']);
    assert.equal(config.mcpServers.fusion.env.PIPE_FUSION_EXPORT_DIR, exportsDir);
  });

  it('removes the turn directory (and its MCP config) once the turn ends, but leaves the exports directory alone', async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'worker-fusion-chat-work-'));
    const exportsDir = mkdtempSync(path.join(tmpdir(), 'worker-fusion-exports-'));

    fakeClaude(path.join(tmpdir(), `fusion-argv-${Date.now()}-b.log`));
    process.env.PIPE_FUSION_EXPORTS_DIR = exportsDir;

    await fusionChat(
      [{ role: 'user', content: 'hi' }],
      'sonnet',
      work,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => ({ version: null, document: null }),
    );

    assert.deepEqual(readdirSync(work), []);
    assert.ok(existsSync(exportsDir));
  });

  it('a Claude run that fails is reported with its output, same as an ordinary chat turn', async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'worker-fusion-chat-work-'));
    const dir = mkdtempSync(path.join(tmpdir(), 'worker-fusion-chat-fail-'));
    const script = path.join(dir, 'claude');

    writeFileSync(script, ['#!/usr/bin/env node', "console.error('boom');", 'process.exit(1);', ''].join('\n'));
    chmodSync(script, 0o755);
    process.env.PATH = `${dir}:${originalPath}`;

    await assert.rejects(
      fusionChat(
        [{ role: 'user', content: 'hi' }],
        'sonnet',
        work,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async () => ({ version: null, document: null }),
      ),
      /boom/,
    );
  });
});
