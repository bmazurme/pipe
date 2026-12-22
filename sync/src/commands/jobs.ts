import { BridgeClient, type WorkerJobSummary } from '../bridgeClient.js';
import { loadConfig } from '../config.js';
import { log } from '../log.js';

export interface JobsOptions {
  status?: string;
  limit?: string | number;
  json?: boolean;
}

type JobsClient = Pick<BridgeClient, 'listJobs'>;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;
const ERROR_MAX = 120;

function parseLimit(value: string | number | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  const n = typeof value === 'number' ? value : /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    throw new Error(`--limit expects a whole number from 1 to ${MAX_LIMIT}.`);
  }
  return n;
}

function formatAge(createdAt: string | null, now: number): string {
  const seconds = Math.floor((now - new Date(createdAt ?? '').getTime()) / 1000);
  if (Number.isNaN(seconds)) return '?';
  if (seconds < 60) return `${Math.max(0, seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
  return line.length > ERROR_MAX ? `${line.slice(0, ERROR_MAX - 1)}…` : line;
}

export function formatJobs(jobs: WorkerJobSummary[], now: number): string {
  const rows = jobs.map((j) => [
    `#${j.id}`,
    j.status,
    j.model ?? '-',
    j.taskKey ?? '-',
    formatAge(j.createdAt, now),
    j.workerName ?? '-',
  ]);
  const widths = [0, 1, 2, 3, 4].map((i) => Math.max(...rows.map((r) => r[i].length)));
  const lines: string[] = [];
  jobs.forEach((j, idx) => {
    const r = rows[idx];
    lines.push(
      r
        .map((cell, i) => (i < widths.length ? cell.padEnd(widths[i]) : cell))
        .join('  ')
        .trimEnd(),
    );
    if (j.status === 'failed' && j.errorMessage && firstLine(j.errorMessage)) {
      lines.push(`    ${firstLine(j.errorMessage)}`);
    }
  });
  return lines.join('\n');
}

// Lists the account's recent worker jobs (what bridge's Worker page shows), so a job id for
// `cancel-job` or tonight's failures can be found without a browser.
export async function jobsCommand(
  options: JobsOptions,
  deps: { client?: JobsClient; now?: () => number } = {},
): Promise<void> {
  const limit = parseLimit(options.limit);
  const client = deps.client ?? new BridgeClient(loadConfig().bridge.apiUrl);
  let jobs = await client.listJobs(limit);
  if (options.status) jobs = jobs.filter((j) => j.status === options.status);

  if (options.json) {
    log.info(JSON.stringify(jobs, null, 2));
    return;
  }

  if (jobs.length === 0) {
    log.info('No worker jobs found.');
    return;
  }

  log.info(formatJobs(jobs, (deps.now ?? Date.now)()));
}
