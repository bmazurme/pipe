import { BridgeClient, BridgeHttpError } from '../bridgeClient.js';
import { loadConfig } from '../config.js';
import { log } from '../log.js';

export interface JobLogOptions {
  tail?: string;
  follow?: boolean;
  interval?: string;
}

export interface JobLogState {
  id: number;
  status: string;
  errorMessage: string | null;
  logs: string | null;
  logsLength?: number;
}

export interface JobLogDeps {
  getJob?: (id: number, logsFrom?: number) => Promise<JobLogState>;
  sleep?: (ms: number) => Promise<void>;
  print?: (text: string) => void;
}

const FINAL = new Set(['succeeded', 'failed', 'cancelled']);

function lastLines(text: string, n: number): string {
  if (n === 0) return text;
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
  const lines = trimmed.split('\n');
  return lines.length <= n ? trimmed : lines.slice(-n).join('\n');
}

function parseCount(name: string, value: string | undefined, fallback: number, min: number): number {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min) throw new Error(`Invalid --${name} "${value}": expected a whole number >= ${min}.`);
  return Number(value);
}

// Prints a worker job's log and status (bridge: GET /worker/jobs/:id). With --follow polls with `logsFrom` and prints only new text.
// Returns the exit code: 1 when the job failed, else 0.
export async function jobLogCommand(jobIdArg: string, options: JobLogOptions, deps: JobLogDeps = {}): Promise<number> {
  if (!/^\d+$/.test(jobIdArg)) throw new Error(`Invalid job id "${jobIdArg}": expected a number.`);
  const id = Number(jobIdArg);
  const tail = parseCount('tail', options.tail, 200, 0);
  const intervalSec = parseCount('interval', options.interval, 5, 1);
  const print = deps.print ?? ((t: string) => process.stdout.write(t.endsWith('\n') ? t : `${t}\n`));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const getJob = deps.getJob ?? ((i, from) => new BridgeClient(loadConfig().bridge.apiUrl).getJob(i, from));

  const fetchJob = async (logsFrom?: number): Promise<JobLogState> => {
    try {
      return await getJob(id, logsFrom);
    } catch (error: unknown) {
      if (error instanceof BridgeHttpError && error.status === 404) {
        throw new Error(`Worker job #${id} not found (no such job on this account).`);
      }
      throw error;
    }
  };

  const report = (job: JobLogState): number => {
    log.info(`Worker job #${id}: ${job.status}${job.status === 'failed' && job.errorMessage ? `: ${job.errorMessage}` : ''}`);
    return job.status === 'failed' ? 1 : 0;
  };

  let job = await fetchJob();
  const first = job.logs ?? '';
  if (first) print(lastLines(first, tail));
  let logsFrom = job.logsLength ?? first.length;

  if (!options.follow || FINAL.has(job.status)) return report(job);

  for (;;) {
    await sleep(intervalSec * 1000);
    job = await fetchJob(logsFrom);
    if (job.logs) print(job.logs);
    logsFrom = job.logsLength ?? logsFrom + (job.logs?.length ?? 0);
    if (FINAL.has(job.status)) return report(job);
  }
}
