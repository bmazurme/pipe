import { StoredFileDirection } from '../storage/entities/stored-file.entity';
import type { StorageService } from '../storage/storage.service';
import type { WorkerCapability } from '../worker/capabilities';
import type { Urgency } from '../worker/limit-planner';
import type { JobModel } from '../worker/entities/job.entity';
import { whyReviewerUnusable } from '../worker/review-model';
import type { WorkerService } from '../worker/worker.service';
import { jobModelOf } from './improve-shared';
import { buildIssueParcel, type IssueRef, type SnapshotFile } from './parcel';

export type IssueParcelTask = IssueRef;

export type IssueJobInput = {
  userId: number;
  files: SnapshotFile[];
  task: IssueParcelTask;
  baseline: Record<string, string>;
  fileName: string;
  taskKey: string;
  // 'sonnet' … 'qwen', or 'custom:<key id>' for a stored custom model (improve-shared.ts).
  model: string;
  // A saved Context the job carries; omitted from the job input unless set.
  contextId?: number | null;
  // Put the baseline (path → sha256) in the parcel so the worker can run scripts/verify-changed.mjs; only the repository's own runs (Improve) have it.
  withBaseline?: boolean;
  requiredCapability?: WorkerCapability;
  // R10: who asked — the Claude-limit planner holds back a 'deferrable' job when the plan's window is nearly used up.
  urgency?: Urgency;
  // The model that checks the result (worker/src/review.ts), in the same notation as `model`; null/absent = no check, the order as before.
  reviewModel?: string | null;
};

// Issue parcel → outbound `issue` file in Storage → Worker job pointing at it. The one
// place that knows what an issue job looks like on the wire; Improve and Lab both use it.
export async function launchIssueJob(
  deps: { storage: StorageService; workers: WorkerService },
  input: IssueJobInput,
) {
  const { userId } = input;
  const { buffer } = await buildIssueParcel(
    input.files,
    input.task,
    new Date(),
    input.baseline,
    { includeBaseline: input.withBaseline },
  );
  const stored = await deps.storage.createFromBuffer(
    userId,
    buffer,
    input.fileName,
    {
      channel: 'issue',
      taskKey: input.taskKey,
      direction: StoredFileDirection.Outbound,
    },
  );
  const main = jobModelOf(input.model);
  const review = reviewOf(main, input.reviewModel);
  const job = await deps.workers.create(
    userId,
    {
      sourceFileId: stored.id,
      ...main,
      ...review.fields,
      ...(input.contextId ? { contextId: input.contextId } : {}),
      ...(input.requiredCapability
        ? { requiredCapability: input.requiredCapability }
        : {}),
    },
    undefined,
    input.urgency,
  );

  return { job, storedFileId: stored.id, reviewSkipped: review.skipped };
}

// The check by a second model, as job fields. A reviewer that is the very model doing the task is no second look: then the job simply runs without a
// check (the router may have picked the reviewer's own model for it), and `skipped` says why.
export function reviewOf(
  main: { model: JobModel; providerCredentialId?: number },
  reviewModel: string | null | undefined,
): {
  fields: { reviewModel?: JobModel; reviewProviderCredentialId?: number };
  skipped: string | null;
} {
  if (!reviewModel) return { fields: {}, skipped: null };

  const reviewer = jobModelOf(reviewModel);
  const why = whyReviewerUnusable(main, reviewer);

  if (why !== null) return { fields: {}, skipped: why };

  return {
    fields: {
      reviewModel: reviewer.model,
      ...(reviewer.providerCredentialId !== undefined
        ? { reviewProviderCredentialId: reviewer.providerCredentialId }
        : {}),
    },
    skipped: null,
  };
}
