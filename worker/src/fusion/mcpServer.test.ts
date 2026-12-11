import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import type { FusionClient, FusionRunResult } from './client.js';
import { buildFusionMcpServer } from './mcpServer.js';

interface ToolResult {
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
  isError?: boolean;
}

function fakeClient(overrides: Partial<FusionClient> = {}): FusionClient {
  return {
    health: async () => ({ ok: true, app: 'Fusion 360', version: '2.1', document: 'Untitled' }),
    info: async () => ({ bodies: 1 }),
    run: async (): Promise<FusionRunResult> => ({ ok: true, stdout: 'hi', stderr: '', error: null, traceback: null, result: null }),
    screenshot: async () => Buffer.from('fake-png'),
    export: async () => Buffer.from('fake-step'),
    ...overrides,
  } as FusionClient;
}

describe('Fusion MCP server', () => {
  let dir: string;
  let client: Client;
  const originalExportDir = process.env.PIPE_FUSION_EXPORT_DIR;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'fusion-mcp-'));
    process.env.PIPE_FUSION_EXPORT_DIR = dir;
  });

  afterEach(async () => {
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
    if (originalExportDir === undefined) delete process.env.PIPE_FUSION_EXPORT_DIR;
    else process.env.PIPE_FUSION_EXPORT_DIR = originalExportDir;
  });

  async function connect(fusion: FusionClient) {
    const server = buildFusionMcpServer({ client: () => fusion });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return client;
  }

  it('lists exactly the five Fusion tools', async () => {
    const c = await connect(fakeClient());
    const tools = (await c.listTools()).tools.map((tool) => tool.name).sort();

    assert.deepEqual(tools, ['fusion_export', 'fusion_health', 'fusion_info', 'fusion_run_script', 'fusion_screenshot']);
  });

  it('fusion_health reports what the add-in says', async () => {
    const c = await connect(fakeClient());
    const result = (await c.callTool({ name: 'fusion_health', arguments: {} })) as ToolResult;

    assert.equal(result.isError, false);
    assert.deepEqual(JSON.parse(result.content[0].text!), { ok: true, app: 'Fusion 360', version: '2.1', document: 'Untitled' });
  });

  it('a Fusion that cannot be reached is a tool error, not a crash of the whole chat turn', async () => {
    const c = await connect(
      fakeClient({
        health: async () => {
          throw new Error('Cannot reach the pipe add-in at http://127.0.0.1:9 — is Fusion 360 running with the add-in started?');
        },
      }),
    );
    const result = (await c.callTool({ name: 'fusion_health', arguments: {} })) as ToolResult;

    assert.equal(result.isError, true);
    assert.match(result.content[0].text!, /is Fusion 360 running/);
  });

  it('fusion_run_script reports stdout, stderr, the returned value and a traceback on failure', async () => {
    const c = await connect(
      fakeClient({
        run: async (source, name, timeoutSec): Promise<FusionRunResult> => {
          assert.equal(source, 'print(1)');
          assert.equal(timeoutSec, 30);
          return { ok: false, stdout: 'out', stderr: 'warn', error: 'boom', traceback: 'line 1', result: { ok: true } };
        },
      }),
    );
    const result = (await c.callTool({
      name: 'fusion_run_script',
      arguments: { source: 'print(1)', timeoutSec: 30 },
    })) as ToolResult;

    assert.equal(result.isError, true);
    const text = result.content[0].text!;
    assert.match(text, /stdout:\nout/);
    assert.match(text, /stderr:\nwarn/);
    assert.match(text, /result: \{"ok":true\}/);
    assert.match(text, /FAILED: boom/);
    assert.match(text, /line 1/);
  });

  it('fusion_run_script defaults the timeout to 120s and refuses one outside 1..1800', async () => {
    let seenTimeout: number | undefined;
    const c = await connect(
      fakeClient({
        run: async (_s, _n, timeoutSec): Promise<FusionRunResult> => {
          seenTimeout = timeoutSec;
          return { ok: true, stdout: '', stderr: '', error: null, traceback: null, result: null };
        },
      }),
    );

    await c.callTool({ name: 'fusion_run_script', arguments: { source: 'pass' } });
    assert.equal(seenTimeout, 120);

    const refused = (await c.callTool({ name: 'fusion_run_script', arguments: { source: 'pass', timeoutSec: 9999 } })) as ToolResult;
    assert.equal(refused.isError, true);
  });

  it('fusion_screenshot answers with an image content block, not text', async () => {
    const c = await connect(fakeClient({ screenshot: async (view, w, h) => {
      assert.equal(view, 'front');
      assert.equal(w, 800);
      assert.equal(h, 600);
      return Buffer.from('png-bytes');
    } }));
    const result = (await c.callTool({ name: 'fusion_screenshot', arguments: { view: 'front', width: 800, height: 600 } })) as ToolResult;

    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].type, 'image');
    assert.equal(result.content[0].mimeType, 'image/png');
    assert.equal(Buffer.from(result.content[0].data!, 'base64').toString(), 'png-bytes');
  });

  it('fusion_screenshot defaults to the iso view at 1024x768', async () => {
    let seen: unknown[] = [];
    const c = await connect(fakeClient({ screenshot: async (...args) => { seen = args; return Buffer.from('x'); } }));

    await c.callTool({ name: 'fusion_screenshot', arguments: {} });
    assert.deepEqual(seen, ['iso', 1024, 768]);
  });

  it('refuses a view or a format the Fusion client does not know', async () => {
    const c = await connect(fakeClient());

    const badView = (await c.callTool({ name: 'fusion_screenshot', arguments: { view: 'sideways' } })) as ToolResult;
    assert.equal(badView.isError, true);

    const badFormat = (await c.callTool({ name: 'fusion_export', arguments: { format: 'obj' } })) as ToolResult;
    assert.equal(badFormat.isError, true);
  });

  it('fusion_export writes the file into the chat scratch directory and tells the worker where', async () => {
    const c = await connect(fakeClient({ export: async (format) => {
      assert.equal(format, 'step');
      return Buffer.from('STEP DATA');
    } }));
    const result = (await c.callTool({ name: 'fusion_export', arguments: { format: 'step' } })) as ToolResult;

    assert.equal(result.isError, false);
    const match = /Saved: (.+\.step) /.exec(result.content[0].text!);
    assert.ok(match, result.content[0].text);
    assert.ok(match![1].startsWith(dir));
    assert.equal(readFileSync(match![1], 'utf8'), 'STEP DATA');
  });

  it('fusion_export fails clearly when the worker did not set a scratch directory', async () => {
    delete process.env.PIPE_FUSION_EXPORT_DIR;
    const c = await connect(fakeClient());
    const result = (await c.callTool({ name: 'fusion_export', arguments: { format: 'stl' } })) as ToolResult;

    assert.equal(result.isError, true);
    assert.match(result.content[0].text!, /PIPE_FUSION_EXPORT_DIR/);
  });
});
