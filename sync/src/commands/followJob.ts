import { log } from '../log.js';

export interface JobState {
  id: number;
  status: string;
  errorMessage: string | null;
  // The whole log's length so far (set when the poll asked for `logsFrom`), so the next poll can skip what was already seen.
  logsLength?: number;
  sourceFileId?: number | null;
  updatedAt?: string | null;
}

// Bridge re-queues a failed job (infra failure, plan limit) as a new job over the same parcel: at most this many such hops are followed.
const MAX_RETRY_HOPS = 3;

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
    // The id of the newest job bridge queued over the same parcel after the failed one (same sourceFileId, larger id), or null.
    findRetry?: (failed: JobState) => Promise<number | null>;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<void> {
  const wait = deps.sleep ?? sleepMs;
  let currentId = jobId;
  let hops = 0;
  let failedChecked = false;
  let logsFrom = SKIP_LOG;
  let lastStatus = '';

  for (;;) {
    try {
      const job = await deps.getJob(currentId, logsFrom);

      if (typeof job.logsLength === 'number') logsFrom = job.logsLength;
      if (job.status !== lastStatus) {
        lastStatus = job.status;
        log.info(`Worker job #${currentId}: ${job.status}.`);
      }

      if (job.status === 'failed' && deps.findRetry && hops < MAX_RETRY_HOPS) {
        const retryId = await deps.findRetry(job);

        if (retryId !== null && retryId > currentId) {
          log.info(
            `Job #${currentId} failed (${job.errorMessage ?? 'no error message'}); bridge re-queued it as #${retryId} — following #${retryId}.`,
          );
          currentId = retryId;
          hops++;
          failedChecked = false;
          logsFrom = SKIP_LOG;
          lastStatus = '';
          continue;
        }

        // The lost-job sweep writes the retry just after the failure: look once more on the next tick before giving up.
        if (!failedChecked) {
          failedChecked = true;
          await wait(intervalSec * 1000);
          continue;
        }
      }

      if (job.status === 'failed' || job.status === 'cancelled') {
        throw new JobFailedError(
          `Worker job #${currentId} ${job.status}${job.errorMessage ? `: ${job.errorMessage}` : ''}. ` +
            'Bridge may have queued an automatic retry — check the Worker page; nothing was pulled.',
        );
      }

      if (job.status === 'succeeded') {
        if (await deps.pullOnce()) {
          deps.onPulled();
          return;
        }
        log.info(`Job #${currentId} succeeded but no result parcel is on bridge yet — trying again.`);
      }
    } catch (error: unknown) {
      if (error instanceof JobFailedError) throw error;
      log.error(error instanceof Error ? error.message : error);
    }

    await wait(intervalSec * 1000);
  }
}

class JobFailedError extends Error {}
