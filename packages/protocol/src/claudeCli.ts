// One place for «run a CLI against untrusted task content»: what the child may inherit, and how it is stopped. Node only — never import it from browser code
// (it is not in the barrel, like ./proxy).
//
// sync's agent-runner and worker's claude runner (and worker's result check) each had their own copy of both, and the sync copy had fallen behind: it signalled
// the direct child only and did not lead a process group, so the dev servers and test watchers a timed-out agent had started outlived it.

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export interface EnvRules {
  // What the child may inherit (matched against the variable's name).
  allow: RegExp;
  // Names that are never handed over — wins over `allow` and over `extra`.
  deny?: RegExp;
  // Further names let through although `allow` does not match them (an operator's own list).
  extra?: Iterable<string>;
}

// The environment of a child process: an allowlist of `base`, never a denied name.
export function buildAllowedEnv(base: NodeJS.ProcessEnv, rules: EnvRules): NodeJS.ProcessEnv {
  const extra = new Set(rules.extra ?? []);
  const env: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || rules.deny?.test(key)) continue;
    if (rules.allow.test(key) || extra.has(key)) env[key] = value;
  }

  return env;
}

// `child.kill` reports a refusal (EPERM — the child runs as another user) as an `error` EVENT with syscall 'kill', not as a throw. It is not the run's failure:
// the process is still there and its own exit ends the run.
export function isKillError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.syscall === 'kill';
}

// Signals the child's whole process group (a child spawned `detached` leads its own, so the processes it started die with it), else the child alone.
// Never throws.
export function killProcessTree(child: Pick<ChildProcess, 'pid' | 'kill'>, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, signal);

      return;
    } catch {
      // no such group any more, or not ours to signal — fall back to the child itself
    }
  }

  try {
    child.kill(signal);
  } catch {
    // already gone
  }
}

// A run that was stopped on purpose: past its deadline, or by the caller's AbortSignal. Carries what the child had printed by then.
export class SpawnDeadlineError extends Error {
  readonly kind: 'timeout' | 'aborted' | 'idle';
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
  readonly limitMs: number;

  constructor(kind: 'timeout' | 'aborted' | 'idle', label: string, limitMs: number, stdout = '', stderr = '', code: number | null = null) {
    super(
      kind === 'timeout'
        ? `${label} timed out after ${Math.round(limitMs / 1000)}s and was killed`
        : kind === 'idle'
          ? `${label} printed nothing for ${Math.round(limitMs / 1000)}s and was killed (stalled)`
          : `${label} was stopped`,
    );
    this.name = 'SpawnDeadlineError';
    this.kind = kind;
    this.limitMs = limitMs;
    this.stdout = stdout;
    this.stderr = stderr;
    this.code = code;
  }
}

// Handle spawnWithDeadline fills in: extendTo(totalMs) moves the limit to a new total, counted from the start (only later, and only before it has fired).
export interface DeadlineHandle {
  extendTo: (totalMs: number) => void;
}

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export interface SpawnWithDeadlineOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  // Given: written to the child's stdin and closed (a prompt does not go on argv — one element over 128 KiB makes spawn fail with E2BIG). Absent: stdin is closed.
  stdin?: string;
  // No limit when absent or not positive.
  timeoutMs?: number;
  // Kill the child (kind 'idle') when it prints nothing on stdout/stderr for this long. No limit when absent or not positive.
  idleTimeoutMs?: number;
  // How long SIGTERM has to work before SIGKILL.
  killGraceMs?: number;
  // Each of stdout and stderr keeps only its last `maxOutputChars` characters (default 1 MiB); 0 keeps nothing, for a caller that works from the callbacks.
  maxOutputChars?: number;
  // The caller's stop request: the same SIGTERM → SIGKILL ladder, ending in a SpawnDeadlineError of kind 'aborted'.
  signal?: AbortSignal;
  // Live output, decoded (a character split across two chunks is not garbled).
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
  // How a signal reaches the child. Default: killProcessTree. A child that runs as another user needs its own way (worker's jobSignal).
  killTree?: (child: ChildProcess, signal: NodeJS.Signals) => void;
  deadline?: DeadlineHandle;
  // What the error messages call the program (default: the command).
  label?: string;
  // Tests: a stand-in for child_process.spawn.
  spawn?: SpawnFn;
}

export interface SpawnResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export const DEFAULT_KILL_GRACE_MS = 5000;
const DEFAULT_MAX_OUTPUT_CHARS = 1024 * 1024;

const tail = (text: string, max: number) => (text.length > max ? text.slice(text.length - max) : text);

// Runs `command` with a deadline. Resolves with what the child printed and its exit code (any code — the caller judges it); rejects with
//   - SpawnDeadlineError  when the deadline passed or `signal` aborted (the child's whole process group was sent SIGTERM, then SIGKILL after `killGraceMs`,
//     and SIGKILL again once the child is gone, for a grandchild that ignored the first),
//   - the spawn error itself otherwise (ENOENT and the like; an `error` event that only reports a refused signal is not one).
export function spawnWithDeadline(command: string, args: string[], options: SpawnWithDeadlineOptions = {}): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const label = options.label ?? command;
    const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const maxChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
    const signal = options.signal;

    if (signal?.aborted) {
      reject(new SpawnDeadlineError('aborted', label, 0));

      return;
    }

    const child = (options.spawn ?? nodeSpawn)(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const killTree = (sig: NodeJS.Signals) => (options.killTree ?? killProcessTree)(child, sig);

    if (options.stdin !== undefined) {
      // A child that exits before reading everything closes the pipe (EPIPE); its exit code reports that, not this.
      child.stdin?.on('error', () => {});
      child.stdin?.end(options.stdin);
    }

    let stdout = '';
    let stderr = '';
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    let timedOut = false;
    let aborted = false;
    let idleTimer: NodeJS.Timeout | undefined;
    let stalled = false;
    const idleMs = options.idleTimeoutMs && options.idleTimeoutMs > 0 ? options.idleTimeoutMs : 0;
    const armIdle = () => {
      if (idleMs <= 0 || stalled || timedOut || aborted) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (timedOut || aborted) return;
        stalled = true;
        startLadder();
      }, idleMs);
    };
    const onOut = (chunk: Buffer | string) => {
      armIdle();
      const text = outDecoder.write(chunk as Buffer);

      if (!text) return;
      if (maxChars > 0) stdout = tail(stdout + text, maxChars);
      options.onStdout?.(text);
    };
    const onErr = (chunk: Buffer | string) => {
      armIdle();
      const text = errDecoder.write(chunk as Buffer);

      if (!text) return;
      if (maxChars > 0) stderr = tail(stderr + text, maxChars);
      options.onStderr?.(text);
    };

    child.stdout?.on('data', onOut);
    child.stderr?.on('data', onErr);

    let killTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let limitMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 0;
    const startedAt = Date.now();
    const startLadder = () => {
      clearTimeout(idleTimer);
      killTree('SIGTERM');
      clearTimeout(killTimer);
      killTimer = setTimeout(() => killTree('SIGKILL'), killGraceMs);
    };
    const armDeadline = () => {
      clearTimeout(timeoutTimer);
      if (limitMs <= 0) return;
      timeoutTimer = setTimeout(
        () => {
          timedOut = true;
          startLadder();
        },
        Math.max(0, limitMs - (Date.now() - startedAt)),
      );
    };
    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      startLadder();
    };
    const clearTimers = () => {
      clearTimeout(timeoutTimer);
      clearTimeout(idleTimer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
    };

    armDeadline();
    armIdle();
    if (options.deadline) {
      options.deadline.extendTo = (totalMs: number) => {
        if (limitMs <= 0 || timedOut || totalMs <= limitMs) return;
        limitMs = totalMs;
        armDeadline();
      };
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error) => {
      // A refused signal is not the run's failure (see isKillError): the child is still running and its exit ends the run.
      if (isKillError(error)) return;
      clearTimers();
      reject(error);
    });

    child.on('close', (code) => {
      clearTimers();
      // A grandchild that ignored SIGTERM must not outlive the child.
      if (timedOut || aborted || stalled) killTree('SIGKILL');
      stdout += outDecoder.end();
      stderr += errDecoder.end();

      if (aborted || timedOut || stalled) {
        const kind = aborted ? 'aborted' : timedOut ? 'timeout' : 'idle';

        reject(new SpawnDeadlineError(kind, label, kind === 'idle' ? idleMs : limitMs, stdout, stderr, code));

        return;
      }

      resolve({ stdout, stderr, code });
    });
  });
}
