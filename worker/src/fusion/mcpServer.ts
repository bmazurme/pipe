import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import {
  FUSION_EXPORT_FORMATS,
  FUSION_VIEWS,
  FusionClient,
  type FusionExportFormat,
  type FusionView,
} from './client.js';
import { readFusionConfig } from './config.js';

// What a live chat on the Fusion worker gets instead of `fusionctl` + a shell: the same four operations
// (health, run a script, screenshot, export), as real MCP tools — `claude -p --mcp-config` loads this server
// for a chat whose model has no other shell (A14; `requiredCapability: 'fusion'` on the chat, same rule as a Job).
// A Worker job keeps the older `fusionctl`/prompt-injection path (jobRunner.ts, fusion/job.ts) unchanged — a
// job already has a shell and a task to write files into; nothing there needed to move.

const MAX_SCRIPT_CHARS = 200_000;
export const EXPORT_DIR_ENV = 'PIPE_FUSION_EXPORT_DIR';

function textResult(text: string, isError = false) {
  return { content: [{ type: 'text' as const, text }], isError };
}

function errorResult(error: unknown) {
  return textResult(error instanceof Error ? error.message : String(error), true);
}

// Where a screenshot/export is written before it is read back as the tool result — the chat's own scratch
// directory (the worker sets this per turn), never Fusion's or the model's choice of path.
function scratchFile(name: string): string {
  const dir = process.env[EXPORT_DIR_ENV]?.trim();

  if (!dir) throw new Error(`${EXPORT_DIR_ENV} is not set — this server must be started by the worker, not by hand`);

  return path.join(dir, name);
}

export interface FusionMcpOptions {
  client?: () => FusionClient;
}

export function buildFusionMcpServer(options: FusionMcpOptions = {}): McpServer {
  const client = options.client ?? (() => new FusionClient(readFusionConfig()));
  const server = new McpServer({ name: 'pipe-fusion', version: '0.1.0' });

  server.registerTool(
    'fusion_health',
    {
      description: 'Is Fusion 360 reachable through the pipe add-in, and which document is active. Call this first.',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => {
      try {
        return textResult(JSON.stringify(await client().health()));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'fusion_info',
    {
      description: 'The active design: bodies, components, bounding box, units.',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => {
      try {
        return textResult(JSON.stringify(await client().info()));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'fusion_run_script',
    {
      description:
        'Runs Python source INSIDE Fusion (the Fusion API: import adsk.core, adsk.fusion). Write it like a Fusion script: ' +
        'define run(context) and use adsk.core.Application.get(). Work in small steps — run, read the output, screenshot, fix, repeat. ' +
        'A script that raises may leave the design half-changed: start the next one from a fresh document ' +
        '(app.documents.add(adsk.core.DocumentTypes.FusionDesignDocumentType)) or undo explicitly.',
      inputSchema: {
        source: z.string().max(MAX_SCRIPT_CHARS).describe('The Python source to run.'),
        timeoutSec: z.number().min(1).max(1800).default(120).describe('How long the script may run.'),
      },
      annotations: { destructiveHint: true },
    },
    async ({ source, timeoutSec }) => {
      try {
        const result = await client().run(source, 'chat-script.py', timeoutSec);
        const lines = [
          result.stdout ? `stdout:\n${result.stdout.replace(/\n$/, '')}` : null,
          result.stderr ? `stderr:\n${result.stderr.replace(/\n$/, '')}` : null,
          result.result !== null && result.result !== undefined ? `result: ${JSON.stringify(result.result)}` : null,
          !result.ok ? `FAILED: ${result.error ?? 'the script raised an exception'}${result.traceback ? `\n${result.traceback.replace(/\n$/, '')}` : ''}` : null,
        ].filter((line): line is string => line !== null);

        return textResult(lines.length > 0 ? lines.join('\n\n') : '(no output)', !result.ok);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'fusion_screenshot',
    {
      description: 'A picture of the active viewport, so you can look at the model instead of guessing.',
      inputSchema: {
        view: z.enum(FUSION_VIEWS as [FusionView, ...FusionView[]]).default('iso'),
        width: z.number().min(64).max(4096).default(1024),
        height: z.number().min(64).max(4096).default(768),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ view, width, height }) => {
      try {
        const png = await client().screenshot(view, width, height);

        return { content: [{ type: 'image' as const, data: png.toString('base64'), mimeType: 'image/png' }] };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'fusion_export',
    {
      description:
        'Exports the active design to a file and gives it back as a download link the owner can open from the chat. ' +
        'Fusion\'s cloud and other people\'s documents are out of reach: work with a new local document.',
      inputSchema: {
        format: z.enum(FUSION_EXPORT_FORMATS as [FusionExportFormat, ...FusionExportFormat[]]),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ format }) => {
      try {
        const data = await client().export(format);
        const file = scratchFile(`export-${Date.now()}.${format}`);

        writeFileSync(file, data);

        return textResult(`Saved: ${file} (${data.length} bytes) — the worker attaches it to the reply.`);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}

export async function main(): Promise<void> {
  await buildFusionMcpServer().connect(new StdioServerTransport());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
  });
}
