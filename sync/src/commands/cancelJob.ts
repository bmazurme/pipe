import * as readline from 'node:readline/promises';
import { BridgeClient } from '../bridgeClient.js';
import { loadConfig } from '../config.js';
import { log } from '../log.js';

export interface CancelJobOptions {
  force?: boolean;
  yes?: boolean;
}

type CancelClient = Pick<BridgeClient, 'getJob' | 'cancelJob'>;

export interface CancelJobDeps {
  client?: CancelClient;
  isTTY?: boolean;
  confirm?: (question: string) => Promise<boolean>;
}

async function askYesNo(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

// Stops a worker job queued with push-issue --run (bridge: POST /worker/jobs/:id/cancel).
export async function cancelJobCommand(
  jobIdArg: string,
  options: CancelJobOptions,
  deps: CancelJobDeps = {},
): Promise<void> {
  if (!/^\d+$/.test(jobIdArg)) {
    throw new Error(`Invalid job id "${jobIdArg}": expected a number.`);
  }
  const id = Number(jobIdArg);
  const client = deps.client ?? new BridgeClient(loadConfig().bridge.apiUrl);

  const job = await client.getJob(id);
  log.info(`Worker job #${id} is ${job.status}.`);

  if (!options.yes) {
    const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!isTTY) {
      throw new Error('Refusing to cancel without confirmation: no TTY, pass --yes to proceed.');
    }
    const ok = await (deps.confirm ?? askYesNo)(`Stop worker job #${id}${options.force ? ' (force)' : ''}? [y/N] `);
    if (!ok) {
      log.info('Aborted, nothing cancelled.');
      return;
    }
  }

  const result = await client.cancelJob(id, Boolean(options.force));
  if (result.status === 'running') {
    log.info(`Job #${id}: stop requested, the worker will confirm.`);
  } else {
    log.info(`Job #${id}: ${result.status}`);
  }
}
