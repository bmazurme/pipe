import { BridgeClient } from '../bridgeClient.js';
import { loadConfig } from '../config.js';
import { log } from '../log.js';

export interface RetryJobOptions {
  model?: string;
  timeout?: string;
}

type RetryClient = Pick<BridgeClient, 'retryJob'>;

export interface RetryJobDeps {
  client?: RetryClient;
}

// Runs a finished worker job again (bridge: POST /worker/jobs/:id/retry). Only adds a job, so no confirmation.
export async function retryJobCommand(
  jobIdArg: string,
  options: RetryJobOptions,
  deps: RetryJobDeps = {},
): Promise<void> {
  if (!/^\d+$/.test(jobIdArg)) {
    throw new Error(`Invalid job id "${jobIdArg}": expected a number.`);
  }
  const id = Number(jobIdArg);

  let timeoutSec: number | undefined;
  if (options.timeout !== undefined) {
    const minutes = /^\d+$/.test(options.timeout) ? Number(options.timeout) : NaN;
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) {
      throw new Error(`Invalid --timeout "${options.timeout}": expected a whole number of minutes from 5 to 240.`);
    }
    timeoutSec = minutes * 60;
  }
  const model = options.model?.trim() || undefined;

  const client = deps.client ?? new BridgeClient(loadConfig().bridge.apiUrl);
  const created = await client.retryJob(id, { model, timeoutSec });
  log.info(`Job #${id} queued again as #${created.id} (${created.model ?? 'default model'})`);
}
