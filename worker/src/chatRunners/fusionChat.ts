import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ChatHistoryEntry } from '../chatBridgeClient.js';
import { buildExitFailureMessage } from '../failureMessage.js';
import { FusionClient } from '../fusion/client.js';
import { readFusionConfig } from '../fusion/config.js';
import { logger } from '../logger.js';
import { makeRunDir, runClaude } from '../modelRunners/claudeRunner.js';
import { createProgressReporter } from './progress.js';
import { EXPORT_DIR_ENV } from '../fusion/mcpServer.js';
import type { ClaudeReport } from '../modelRunners/claudeUsage.js';
import type { ClaudeModel } from '../providers.js';
import { buildPrompt } from './claudeChat.js';

// A live, multi-turn conversation that drives Fusion 360 through real MCP tools (fusion_health/info/run_script/screenshot/export,
// worker/src/fusion/mcpServer.ts) instead of the shell + fusionctl a Worker job uses (jobRunner.ts, fusion/job.ts — unchanged, it
// already has a shell and a task to write files into). `claude -p` is given the MCP server with `--mcp-config`; the model calls its
// tools the same way it would any other MCP tool. Only on a worker that has the `fusion` capability (checked by bridge's claim), and
// only for a Claude model (chat.service.ts already refuses any other at creation) — this is enforced again here, defensively.

// Where fusion_export writes files: NOT the turn's own scratch directory (gone the moment the turn ends, same as a job's `jobDir`)
// but a folder that stays on this Mac, so the owner can open what the model exported from the Finder, across turns and restarts.
export const EXPORTS_DIR_ENV = 'PIPE_FUSION_EXPORTS_DIR';

export function fusionExportsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env[EXPORTS_DIR_ENV]?.trim() || path.join(homedir(), 'pipe-fusion-exports');
}

function fusionMcpInstructions(): string {
  return [
    'This conversation runs on a Mac with Autodesk Fusion 360 open. You can look at and change the live model with these tools:',
    '- fusion_health — is Fusion reachable, which document is active. Call this first.',
    '- fusion_info — bodies, components, bounding box, units of the active design.',
    '- fusion_run_script — runs Python INSIDE Fusion (adsk.core/adsk.fusion); define run(context). Work in small steps: run, read the output, screenshot, fix, repeat.',
    '- fusion_screenshot — a picture of the active viewport; look at it before telling the owner the model is right.',
    '- fusion_export — exports the active design to a file kept on this Mac; tell the owner the path it reports so they can open it.',
    'Make the model parametric where it makes sense (named user parameters, units in centimetres). You cannot reach Fusion\'s cloud or ' +
      'other people\'s documents — work with a new local document. If fusion_health fails, say so plainly instead of pretending the model was built.',
  ].join('\n');
}

export class FusionNotReachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FusionNotReachableError';
  }
}

function writeMcpConfig(dir: string, mcpServerPath: string, exportsDir: string): string {
  const configPath = path.join(dir, 'fusion-mcp.json');

  writeFileSync(
    configPath,
    JSON.stringify({
      mcpServers: {
        fusion: {
          command: process.execPath,
          args: [mcpServerPath],
          env: { [EXPORT_DIR_ENV]: exportsDir },
        },
      },
    }),
  );

  return configPath;
}

export async function fusionChat(
  history: ChatHistoryEntry[],
  claudeModel: ClaudeModel,
  workDir: string,
  proxyUrl?: string,
  onReport?: (report: ClaudeReport) => void,
  claudeToken?: string | null,
  onProgress?: (text: string) => void | Promise<void>,
  context?: string | null,
  timeoutMs?: number,
  signal?: AbortSignal,
  // Injectable for tests; defaults to a real health check against the add-in and the real built MCP server.
  checkFusion: () => Promise<{ version: string | null; document: string | null }> = async () =>
    new FusionClient(readFusionConfig()).health(),
  mcpServerPath: string = fileURLToPath(new URL('../fusion/mcpServer.js', import.meta.url)),
): Promise<{ text: string; reasoning: string | null }> {
  let health: { version: string | null; document: string | null };

  try {
    health = await checkFusion();
  } catch (error) {
    throw new FusionNotReachableError(error instanceof Error ? error.message : String(error));
  }

  mkdirSync(workDir, { recursive: true });
  const turnDir = makeRunDir(workDir, 'chat-');
  const exportsDir = fusionExportsDir();

  mkdirSync(exportsDir, { recursive: true });

  try {
    const prompt = `${fusionMcpInstructions()}\n\nFusion is reachable${health.version ? ` (${health.version})` : ''}${health.document ? `, active document: ${health.document}` : ''}.\n\n${buildPrompt(history, new Set(), context, false)}`;
    const configPath = writeMcpConfig(turnDir, mcpServerPath, exportsDir);
    const progress = onProgress ? createProgressReporter(onProgress) : undefined;
    const result = await runClaude(
      turnDir,
      prompt,
      claudeModel,
      () => {},
      proxyUrl,
      claudeToken,
      timeoutMs,
      undefined,
      signal,
      progress?.push,
      ['--mcp-config', configPath, '--strict-mcp-config'],
    ).finally(() => progress?.stop());

    if (result.report) onReport?.(result.report);

    if (result.exitCode !== 0) {
      throw new Error(buildExitFailureMessage(result.exitCode, result.output));
    }

    return { text: result.output.trim(), reasoning: progress?.reasoning() || null };
  } finally {
    try {
      rmSync(turnDir, { recursive: true, force: true });
    } catch (err) {
      logger.warn({ err, turnDir }, 'could not remove chat turn dir');
    }
  }
}
