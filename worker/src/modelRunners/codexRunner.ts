import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { buildAllowedEnv, DEFAULT_KILL_GRACE_MS, SpawnDeadlineError, spawnWithDeadline } from '@pipe/protocol/claudeCli';

import { CancelledError } from '../cancelled.js';
import { signalJobTree } from '../jobSignal.js';
import { applyRunnerIdentity, asUser } from '../runAs.js';
import { makeRunDir, type RunDeadline } from './claudeRunner.js';

// OpenAI's Codex CLI on the owner's ChatGPT plan. The sign-in (the auth.json of `codex login`) comes from bridge, LEASED to this one run: Codex
// refreshes it, and its refresh token is single-use, so two runs must never refresh the same copy (bridge hands a sign-in to one run at a time). The
// CLI gets a CODEX_HOME of its own for the run, with only that file in it; whatever the CLI left there afterwards is handed back to bridge, which keeps
// it for the next run (CodexCredentialsService.release on bridge's side).

/** A leased sign-in, as the claim hands it over. */
export interface CodexLease {
  credentialId: number;
  leaseToken: string;
  authJson: string;
}

/** What goes back to bridge when the run is over: the file as the CLI left it (null = unchanged or unreadable), and why the CLI could not run. */
export interface CodexHandBack {
  authJson: string | null;
  failure: string | null;
}

export interface CodexRunResult {
  exitCode: number;
  // The model's last message (what a chat shows, what a job reports).
  output: string;
  // Why the CLI could not do the turn (its own words), null when it did.
  failure: string | null;
}

// A run that did not end on its own: a timeout, or the CLI missing.
export class CodexRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodexRunError';
  }
}

/** Pinned with the image (worker/Dockerfile); jobs and chats run this exact CLI. */
export const CODEX_CLI_VERSION = '0.175.0';

// The CLI runs arbitrary code from task text: it gets the proxy, its own CODEX_HOME, and the basics — never the worker's key or provider keys.
const DENIED_ENV = /^(BRIDGE_API_KEY|OPENAI_|CODEX_API_KEY|DEEPSEEK_|QWEN_|CLAUDE_CODE_OAUTH_TOKEN)|_FILE$/;
const ALLOWED_ENV = /^(PATH|HOME|LANG|TMPDIR|TERM|USER|SHELL|(HTTP|HTTPS|ALL|NO)_PROXY|LC_.*|XDG_.*)$/i;

export function buildCodexEnv(base: NodeJS.ProcessEnv, codexHome: string, proxyUrl?: string): NodeJS.ProcessEnv {
  const env = buildAllowedEnv(base, { allow: ALLOWED_ENV, deny: DENIED_ENV });
  // OpenAI does not serve requests from Russia: the CLI must go through the worker's VPN tunnel. It is built on reqwest, which reads these.
  if (proxyUrl) Object.assign(env, { HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, ALL_PROXY: proxyUrl });
  env.CODEX_HOME = codexHome;
  return env;
}

export type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access';

// `codex exec`, non-interactive: JSON events on stdout, the prompt on stdin (`-`, no argv size limit), no session files kept (--ephemeral), the
// owner's own ~/.codex/config.toml never read (--ignore-user-config) and approval prompts off — nobody is there to approve, and `codex exec`
// rejects any request it would ask. A job runs with full access the way `claude --dangerously-skip-permissions` does: the worker's container and
// its job user are the sandbox (worker/README.md); a chat turn only reads.
export function codexArgs(sandbox: CodexSandbox): string[] {
  return ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '-c', 'approval_policy="never"', '--sandbox', sandbox, '-'];
}

/** A CODEX_HOME for one run holding only the leased sign-in; group-writable with WORKER_RUN_AS, so the CLI (another user) can refresh it. */
export function prepareCodexHome(parent: string, authJson: string, runAs: string | undefined = process.env.WORKER_RUN_AS?.trim() || undefined): string {
  const home = makeRunDir(parent, 'codex-home-', runAs);
  const file = path.join(home, 'auth.json');
  writeFileSync(file, authJson, { mode: runAs ? 0o660 : 0o600 });
  chmodSync(file, runAs ? 0o660 : 0o600);
  return home;
}

/** What to hand back: the file as the CLI left it when it differs from what it was given. */
export function readHandBack(codexHome: string, given: string, failure: string | null): CodexHandBack {
  let after: string | null = null;
  try {
    after = readFileSync(path.join(codexHome, 'auth.json'), 'utf8');
  } catch {
    after = null;
  }
  return { authJson: after !== null && after.trim() !== given.trim() ? after : null, failure };
}

/** Reads `codex exec --json` events: the agent's messages, what it ran, and why a turn failed. Unknown events are ignored, never fatal. */
export class CodexStreamParser {
  private buffer = '';
  finalText: string | null = null;
  failure: string | null = null;
  usage: { input: number; output: number } | null = null;

  constructor(
    private readonly onLog: (text: string) => void,
    private readonly onText?: (text: string) => void,
  ) {}

  push(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline !== -1) {
      this.line(this.buffer.slice(0, newline));
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf('\n');
    }
  }

  end(): void {
    if (this.buffer.trim()) this.line(this.buffer);
    this.buffer = '';
  }

  private line(raw: string): void {
    const text = raw.trim();
    if (!text) return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Not an event (a warning the CLI printed): kept in the log as it is.
      this.onLog(`${text}\n`);
      return;
    }
    const item = (event.item ?? {}) as Record<string, unknown>;
    switch (event.type) {
      case 'item.completed':
        if (item.type === 'agent_message' && typeof item.text === 'string') {
          this.finalText = item.text;
          this.onLog(`${item.text}\n`);
          this.onText?.(item.text);
        } else if (item.type === 'command_execution' && typeof item.command === 'string') {
          this.onLog(`$ ${item.command}${typeof item.exit_code === 'number' ? ` (exit ${item.exit_code})` : ''}\n`);
        } else if (item.type === 'file_change' && Array.isArray(item.changes)) {
          for (const change of item.changes as { path?: string; kind?: string }[]) this.onLog(`${change.kind ?? 'change'} ${change.path ?? ''}\n`);
        }
        return;
      case 'turn.failed': {
        const message = ((event.error ?? {}) as { message?: unknown }).message;
        if (typeof message === 'string') this.failure = message;
        this.onLog(`turn failed: ${this.failure ?? 'unknown reason'}\n`);
        return;
      }
      case 'error':
        if (typeof event.message === 'string') {
          this.failure = event.message;
          this.onLog(`error: ${event.message}\n`);
        }
        return;
      case 'turn.completed': {
        const usage = (event.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
        this.usage = { input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0 };
        return;
      }
      default:
        return;
    }
  }
}

export function codexCommand(args: string[], runAs: string | undefined = process.env.WORKER_RUN_AS?.trim() || undefined): { command: string; args: string[] } {
  if (!runAs) return { command: 'codex', args };
  return asUser(runAs, ['codex', ...args]);
}

export interface CodexRunOptions {
  cwd: string;
  prompt: string;
  lease: CodexLease;
  // Where the run's CODEX_HOME is made (the worker's work dir).
  scratchDir: string;
  sandbox: CodexSandbox;
  onOutput: (chunk: string) => void;
  onText?: (text: string) => void;
  proxyUrl?: string;
  timeoutMs?: number;
  killGraceMs?: number;
  signal?: AbortSignal;
  deadline?: RunDeadline;
  // Hands the sign-in back to bridge. Called exactly once, whatever happens to the run — a lease that is never released keeps the sign-in busy
  // until it lapses. Must not throw.
  release: (handBack: CodexHandBack) => Promise<void>;
}

export async function runCodex(options: CodexRunOptions): Promise<CodexRunResult> {
  if (options.signal?.aborted) throw new CancelledError();

  const runAsUser = process.env.WORKER_RUN_AS?.trim() || undefined;
  const codexHome = prepareCodexHome(options.scratchDir, options.lease.authJson, runAsUser);
  const env = buildCodexEnv(process.env, codexHome, options.proxyUrl);
  if (runAsUser) applyRunnerIdentity(env, runAsUser);
  const stream = new CodexStreamParser(options.onOutput, options.onText);
  let stderr = '';
  let failure: string | null = null;

  try {
    const cmd = codexCommand(codexArgs(options.sandbox), runAsUser);
    const { code } = await spawnWithDeadline(cmd.command, cmd.args, {
      cwd: options.cwd,
      env,
      stdin: options.prompt,
      timeoutMs: options.timeoutMs,
      killGraceMs: options.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
      signal: options.signal,
      deadline: options.deadline,
      label: 'codex',
      maxOutputChars: 0,
      onStdout: (text) => stream.push(text),
      onStderr: (text) => {
        stderr = (stderr + text).slice(-4000);
        options.onOutput(text);
      },
      killTree: (child, sig) => signalJobTree(child, sig, runAsUser),
    });
    stream.end();
    failure = code === 0 ? null : (stream.failure ?? (stderr.trim().split('\n').pop() || `codex exited with code ${code ?? 'unknown'}`));

    return { exitCode: code ?? 1, output: stream.finalText ?? (failure ?? ''), failure };
  } catch (error) {
    stream.end();
    failure = stream.failure;
    if (error instanceof SpawnDeadlineError) {
      if (error.kind === 'aborted') throw new CancelledError();
      throw new CodexRunError(error.message);
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new CodexRunError('"codex" binary not found on PATH — this worker image has no Codex CLI (update the worker)');
    }
    throw error;
  } finally {
    const handBack = readHandBack(codexHome, options.lease.authJson, failure);
    rmSync(codexHome, { recursive: true, force: true });
    await options.release(handBack).catch(() => undefined);
  }
}
