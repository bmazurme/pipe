import { log } from '../log.js';

export interface JobState {
  id: number;
  status: string;
  errorMessage: string | null;
  // The whole log's length so far (set when the poll asked for `logsFrom`), so the next poll can skip what was already seen.
  logsLength?: number;
}

// `logsFrom` far past any real log: the first poll asks for no log text at all, only its length.
const SKIP_LOG = 2_000_000_000;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Waits for a queued worker job to finish, then pulls its result. `succeeded`: a pull pass per tick until one finds the parcel (a
// pull that finds nothing yet or throws — a dirty tree, a blip — is retried on the next tick); `failed`/`cancelled`: throws with the
// job's error, without pulling, so the CLI exits 1. A thrown getJob is logged and the next tick goes on — this mode exists to wait
// unattended.
export async function followJob(
  jobId: number,
  intervalSec: number,
  deps: {
    getJob: (id: number, logsFrom: number) => Promise<JobState>;
    pullOnce: () => Promise<boolean>;
    onPulled: () => void;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<void> {
  const wait = deps.sleep ?? sleepMs;
  let logsFrom = SKIP_LOG;
  let lastStatus = '';

  for (;;) {
    try {
      const job = await deps.getJob(jobId, logsFrom);

      if (typeof job.logsLength === 'number') logsFrom = job.logsLength;
      if (job.status !== lastStatus) {
        lastStatus = job.status;
        log.info(`Worker job #${jobId}: ${job.status}.`);
      }

      if (job.status === 'failed' || job.status === 'cancelled') {
        throw new JobFailedError(
          `Worker job #${jobId} ${job.status}${job.errorMessage ? `: ${job.errorMessage}` : ''}. ` +
            'Bridge may have queued an automatic retry — check the Worker page; nothing was pulled.',
        );
      }

      if (job.status === 'succeeded') {
        if (await deps.pullOnce()) {
          deps.onPulled();
          return;
        }
        log.info(`Job #${jobId} succeeded but no result parcel is on bridge yet — trying again.`);
      }
    } catch (error: unknown) {
      if (error instanceof JobFailedError) throw error;
      log.error(error instanceof Error ? error.message : error);
    }

    await wait(intervalSec * 1000);
  }
}

class JobFailedError extends Error {}
