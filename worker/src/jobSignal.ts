import { spawnSync } from 'node:child_process';

import { asUser, runAsVia } from './runAs.js';

// Stopping job code that runs as another OS user (WORKER_RUN_AS).
//
// kill(2) from the worker to a process of another uid is EPERM unless the worker holds CAP_KILL (or shares the uid):
//   sudo    — `sudo` is setuid but keeps the REAL uid of whoever started it, so the worker may still signal it and it relays the signal to the CLI.
//             Signalling the whole group (which has the runner's processes in it as well as sudo) also succeeds, as long as one member is allowed.
//   setpriv — the container image (S1). `setpriv` does not stay around: it switches uid and execs the CLI IN PLACE, so the job process has the runner's
//             uid and the worker (CAP_SETUID/CAP_SETGID only, deliberately no CAP_KILL) cannot signal it at all. A deadline or a «stop» then ended in
//             `kill EPERM` — the run failed with that, instead of «timed out» / «cancelled», and the CLI and its tool processes kept running.
// The way in is the way the job was started: a short-lived process of the runner's uid (no capabilities, no new privileges) sends the signal.

export type SignalSpawn = typeof spawnSync;

const SIGNAL_NAME = /^SIG[A-Z0-9]{2,12}$/;
const HELPER_TIMEOUT_MS = 5_000;

// The command that signals the process group `pgid` as `runAs`; null when no such helper is needed (sudo, or Windows).
export function signalGroupCommand(
  runAs: string,
  pgid: number,
  signal: NodeJS.Signals,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } | null {
  if (process.platform === 'win32' || runAsVia(env) !== 'setpriv') return null;
  if (!Number.isInteger(pgid) || pgid <= 1 || !SIGNAL_NAME.test(signal)) throw new Error(`refusing to signal group ${pgid} with ${signal}`);

  return asUser(runAs, ['sh', '-c', 'kill -s "$1" -- "-$2"', 'sh', signal.slice(3), String(pgid)], env);
}

// Signals a job's process tree: the helper above where the worker is not allowed to signal it itself, else the whole group (the CLI leads its own, so the
// tool processes it started die with it), else the child alone. Never throws, and never makes the child emit a spurious `error`.
export function signalJobTree(
  child: { pid?: number; kill: (signal: NodeJS.Signals) => boolean },
  signal: NodeJS.Signals,
  runAs?: string,
  run: SignalSpawn = spawnSync,
): void {
  if (process.platform !== 'win32' && child.pid) {
    if (runAs) {
      try {
        const helper = signalGroupCommand(runAs, child.pid, signal);

        if (helper) {
          const result = run(helper.command, helper.args, { stdio: 'ignore', timeout: HELPER_TIMEOUT_MS });

          if (!result.error && result.status === 0) return;
        }
      } catch {
        // fall through to the direct attempts
      }
    }

    try {
      process.kill(-child.pid, signal);

      return;
    } catch {
      // no such group any more, or not ours to signal — fall back to the CLI itself
    }
  }

  try {
    child.kill(signal);
  } catch {
    // already gone
  }
}

// `child.kill` reports a refusal as an `error` EVENT (syscall 'kill'), not as a throw: the run must not be failed with it — the process is still there and
// its own exit is what ends the run.
export function isKillError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.syscall === 'kill';
}
