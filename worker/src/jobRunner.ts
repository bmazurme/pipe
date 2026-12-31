import { mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { encryptBuffer } from '@pipe/protocol';

import { RemoteJob, WorkerBridgeClient } from './bridgeClient.js';
import { CancelledError } from './cancelled.js';
import type { WorkerConfig } from './config.js';
import { buildExitFailureMessage, describeFailure, isNetworkFailure } from './failureMessage.js';
import { prepareFusionJob } from './fusion/job.js';
import type { ClaudeReport } from './modelRunners/claudeUsage.js';
import { ClaudeRunError, makeRunDir, runClaude, shareRunDir, type RunDeadline, type RunResult } from './modelRunners/claudeRunner.js';
import { CodexRunError, runCodex, type CodexHandBack } from './modelRunners/codexRunner.js';
import { runOpenAiCompatible } from './modelRunners/openAiCompatibleRunner.js';
import { HEARTBEAT_INTERVAL_MS } from './heartbeat.js';
import { changedFiles, collectResult, describeChangedFiles, ResultTooLargeError, writeParcelToDir } from './jobFiles.js';
import { jobLogger } from './logger.js';
import { splitLogChunk } from './logChunks.js';
import { buildResultParcel, describeTask, extractParcel, type ExtractedParcel } from './parcel.js';
import { makeRedactor, maxSecretLength } from './redact.js';
import { routeFor } from './openAiRequest.js';
import { resolveProvider } from './providers.js';
import { requireShell } from './shell.js';
import { extractQuestions, withQuestionsInstruction } from './taskQuestions.js';
import { withContext } from './taskContext.js';
import { BASELINE_FILE, clearVerification, verifyJob, writeVerification, type Verification } from './verification.js';
import { buildReviewPrompt, buildReworkPrompt, copyForReview, describeChangesForReview, mergeReports, parseVerdict, REVIEW_TIMEOUT_SEC, summariseReview, type ReviewVerdict } from './review.js';
import { runReviewLoop } from './reviewLoop.js';

// A reviewer only reads: no shell, no edits, no network tools (it also works in a throwaway copy, so this is the second fence, not the only one).
const REVIEWER_CLAUDE_ARGS = ['--disallowedTools', 'Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch'];

export const SHUTDOWN_FAILURE_MESSAGE = 'Worker was stopped (SIGTERM) before the job finished — start it again';

// Model output can arrive many times a second — one POST per chunk would
// mean bridge fields a request storm for the duration of every job. Batched
// into one append every LOG_FLUSH_INTERVAL_MS instead.
const LOG_FLUSH_INTERVAL_MS = 1500;

// While bridge is slow or unreachable the unsent log waits in memory, but never more than this: past it the
// oldest text is dropped and one marker says how much.
const MAX_PENDING_LOG_CHARS = 2_000_000;

// At the end of a job the unsent log tail gets this long to reach bridge. The final status is already reported
// by then, and a worker stuck draining logs neither heartbeats nor claims the next job.
const LOG_DRAIN_TIMEOUT_MS = 30_000;

// How often a running job asks bridge whether its owner pressed "stop".
const CANCEL_POLL_INTERVAL_MS = 3000;

export { HEARTBEAT_INTERVAL_MS };

function resultFilename(job: RemoteJob): string {
  return `worker-result-${job.id}.zip${job.resultPublicKey ? '.enc' : ''}`;
}

function partialResultFilename(job: RemoteJob): string {
  return `worker-result-${job.id}-partial.zip${job.resultPublicKey ? '.enc' : ''}`;
}

// One job at a time, in a fresh temp directory that's always removed after
// (success or failure) — worker has no persistent git clone/origin of
// anything, it only ever round-trips a single parcel's own file set. Per
// sync's ROADMAP.md's isolation requirement, this process itself should run
// as a dedicated unprivileged OS user with no access to real secrets — see
// worker/README.md and systemd/pipe-worker.service.
export async function processJob(
  client: WorkerBridgeClient,
  job: RemoteJob,
  config: WorkerConfig,
  options: {
    cancelPollMs?: number;
    shutdown?: AbortSignal;
    forceShutdown?: AbortSignal;
    logFlushMs?: number;
    logDrainMs?: number;
    maxPendingLogChars?: number;
  } = {},
): Promise<void> {
  let jobDir: string | undefined;
  let downloadedParcel: ExtractedParcel | undefined;
  // Structured (pino) logger for this job's own lifecycle events — distinct
  // from `log` below, which forwards the model's textual output to bridge.
  const jlog = jobLogger(job.id);

  // At most one send is in flight: `flushed` is that send, and text logged meanwhile stays in `pendingLog` until
  // the first tick after it finished, so chunks reach bridge in order and a slow bridge cannot pile up a queue of
  // requests (each of which may wait out the whole API timeout).
  let pendingLog = '';
  let flushed: Promise<void> = Promise.resolve();
  let sending = false;
  // Characters of the send in flight not attempted yet — what a timed-out final drain leaves behind.
  let inFlightChars = 0;
  let droppedChars = 0;
  const maxPendingLog = options.maxPendingLogChars ?? MAX_PENDING_LOG_CHARS;

  // A burst (a large file read, a test run dump) can exceed what bridge accepts in one chunk, so it goes out as
  // several capped pieces. Each piece is caught on its own: one rejected piece leaves a single warning and the
  // rest still arrive, instead of the whole batch silently disappearing.
  // The job's credentials must never reach bridge's logs. A secret may be split across two chunks, so between
  // timed flushes the last (longest secret - 1) characters stay in the buffer until more text (or the end) arrives.
  let providerKey: string | undefined;
  // The reviewer's own credentials (a second model, review.ts) must stay out of bridge's logs just as the main model's do.
  let reviewerKey: string | undefined;
  const codexSecrets = codexTokens(job.codex?.authJson);
  const secrets = () => [job.claudeToken, providerKey, job.review?.claudeToken, reviewerKey, config.bridgeApiKey, ...codexSecrets];
  // A Codex job's sign-in goes back to bridge exactly once: from the run itself, or — when the job failed before the run started — at the end.
  let codexReleased = !job.codex;
  const releaseCodex = async (handBack: CodexHandBack): Promise<void> => {
    if (codexReleased || !job.codex) return;
    codexReleased = true;
    await client.releaseCodex(job.codex, handBack);
  };
  const redact = (text: string) => makeRedactor(secrets())(text);

  const flushLog = (final = false) => {
    if (sending || (!pendingLog && !droppedChars)) return;
    let text = redact(pendingLog);
    const hold = final ? 0 : Math.max(0, maxSecretLength(secrets()) - 1);
    if (hold > 0) {
      const cut = Math.max(0, text.length - hold);
      pendingLog = text.slice(cut);
      text = text.slice(0, cut);
    } else {
      pendingLog = '';
    }
    if (droppedChars) {
      text = `[… ${droppedChars} chars of log dropped while bridge was unreachable]\n${text}`;
      droppedChars = 0;
    }
    if (!text) return;
    const pieces = splitLogChunk(text);
    sending = true;
    inFlightChars = text.length;
    flushed = (async () => {
      for (const piece of pieces) {
        try {
          await client.appendLog(job.id, piece);
        } catch (error) {
          jlog.warn({ err: error, chars: piece.length }, 'failed to forward a log chunk to bridge');
        }
        inFlightChars -= piece.length;
      }
    })().finally(() => {
      sending = false;
      inFlightChars = 0;
    });
  };

  // Sends everything still buffered, one send after another, until nothing is left.
  let drainGivenUp = false;
  const drainLog = async () => {
    for (;;) {
      await flushed;
      if (drainGivenUp || (!pendingLog && !droppedChars)) return;
      flushLog(true);
    }
  };

  const log = (chunk: string) => {
    pendingLog += chunk;
    if (pendingLog.length > maxPendingLog) {
      // Masked before cutting, so the cut can never leave the tail of a credential at the head of the buffer.
      pendingLog = redact(pendingLog);
      const excess = pendingLog.length - maxPendingLog;
      if (excess > 0) {
        pendingLog = pendingLog.slice(excess);
        droppedChars += excess;
      }
    }
    process.stdout.write(chunk);
  };

  const flushInterval = setInterval(() => flushLog(), options.logFlushMs ?? LOG_FLUSH_INTERVAL_MS);

  // The owner's "stop": polled on its own timer (a CLI printing nothing sends no log
  // chunks to piggyback on), never overlapping, and a failed poll just tries again.
  const cancel = new AbortController();
  // The time limit can be raised while a claude run goes: the poll below moves it.
  const deadline: RunDeadline = { extendTo: () => {} };
  let baseTimeoutSec = 0;
  let extendedBySec = 0;
  let polling = false;
  const cancelPoll = setInterval(() => {
    if (polling || cancel.signal.aborted) return;
    polling = true;
    client
      .getRunState(job.id)
      .then((state) => {
        if (state.cancelRequested) {
          log('Stop requested — stopping the run...\n');
          cancel.abort();
          return;
        }
        const extra = state.extraTimeoutSec ?? 0;
        if (extra > extendedBySec && baseTimeoutSec > 0) {
          extendedBySec = extra;
          const totalSec = baseTimeoutSec + extra;
          deadline.extendTo(totalSec * 1000);
          log(`Time limit extended to ${totalSec}s\n`);
        }
      })
      .catch((error) => jlog.warn({ err: error }, 'could not check for a stop request'))
      .finally(() => {
        polling = false;
      });
  }, options.cancelPollMs ?? CANCEL_POLL_INTERVAL_MS);

  // A worker shutdown reuses the owner-stop ladder, but is reported as a failure.
  // With a grace period (WORKER_SHUTDOWN_GRACE_SEC) the first shutdown signal only lets the run finish; the stop
  // ladder starts when the grace ends or a second signal (`forceShutdown`) arrives.
  let shutdownRequested = false;
  let graceTimer: NodeJS.Timeout | undefined;
  const hardStop = () => {
    if (shutdownRequested) return;
    shutdownRequested = true;
    if (graceTimer) clearTimeout(graceTimer);
    log('Worker is shutting down — stopping the run...\n');
    cancel.abort();
  };
  const onShutdown = () => {
    const graceSec = config.shutdownGraceSec ?? 0;
    if (graceSec <= 0 || options.forceShutdown?.aborted) {
      hardStop();
      return;
    }
    if (graceTimer || shutdownRequested) return;
    log(`Worker is shutting down — finishing the current job (up to ${graceSec}s)…\n`);
    graceTimer = setTimeout(hardStop, graceSec * 1000);
  };
  if (options.shutdown?.aborted) onShutdown();
  else options.shutdown?.addEventListener('abort', onShutdown, { once: true });
  if (options.forceShutdown?.aborted) hardStop();
  else options.forceShutdown?.addEventListener('abort', hardStop, { once: true });

  // Best-effort, like log forwarding: a missed ping must never fail the job.
  const heartbeatInterval = setInterval(() => {
    void (async () => client.heartbeat(config.workerName))().catch((error) => {
      jlog.warn({ err: error }, 'failed to send heartbeat to bridge');
    });
  }, HEARTBEAT_INTERVAL_MS);

  try {
    mkdirSync(config.workDir, { recursive: true });
    jobDir = makeRunDir(config.workDir, `job-${job.id}-`);

    await client.updateStatus(job.id, 'running');
    log(`Claimed job ${job.id} (model: ${job.model})\n`);

    const parcelBuffer = await client.downloadParcel(job.id);
    const parcel = extractParcel(parcelBuffer);
    downloadedParcel = parcel;
    // The gate's baseline is what bridge sent, kept in memory: the model can rewrite the file on disk.
    const parcelBaseline = parcel.files.find((file) => file.relPath === BASELINE_FILE)?.content ?? null;

    writeParcelToDir(jobDir, parcel);
    // With WORKER_RUN_AS the model runs as the other user: what was just unpacked must be writable by it.
    shareRunDir(jobDir, config.runAs);

    let prompt = withContext(describeTask(parcel), job.context, job.history);
    // The key stored in bridge for this account wins; the environment is the fallback for a worker not moved yet.
    const provider = resolveProvider(job.model, process.env, job.provider);
    if (provider.tool === 'openai-compatible') providerKey = provider.apiKey;

    if (job.context?.trim()) log('Attached context: yes\n');
    if (job.history?.trim()) log('Attached context: outcomes of earlier runs\n');

    // Fail the job up front rather than let it run with no shell and open an unchecked pull request.
    if (provider.tool === 'claude' || provider.tool === 'codex') requireShell();
    if (provider.tool === 'codex' && !job.codex) {
      throw new Error('A Codex job came without a ChatGPT sign-in from bridge — upload one on the Worker page (codex login → auth.json)');
    }

    // A job is a tool-calling loop; a model that cannot call functions can only chat.
    if (provider.tool === 'openai-compatible' && provider.supportsTools === false) {
      throw new Error(`${provider.model} does not call functions, so it cannot run a job — use it in a chat, or pick another model`);
    }

    // A job that needs Fusion 360: check it answers before the model starts, and tell the model how to drive it.
    if (job.requiredCapability === 'fusion') {
      prompt = await prepareFusionJob(prompt, {
        ctlPath: fileURLToPath(new URL('./fusion/fusionctl.js', import.meta.url)),
        providerTool: provider.tool === 'openai-compatible' ? 'openai' : 'claude',
        log,
      });
    }

    prompt = withQuestionsInstruction(prompt);

    // A limit chosen for this job at launch wins over the worker-wide setting.
    const timeoutSec = job.timeoutSec ?? config.jobTimeoutSec;
    if (provider.tool === 'claude' || provider.tool === 'codex') baseTimeoutSec = timeoutSec;
    log(`Time limit: ${timeoutSec}s${job.timeoutSec != null ? ' (set for this job)' : ''}\n`);

    // Where the requests to the model server go (the runner decides again from the same inputs); a key that needs the VPN fails here.
    if (provider.tool === 'openai-compatible') log(`Route to ${provider.model}: ${routeFor(provider, config.proxyUrl).reason}\n`);

    log(`Running ${provider.tool === 'claude' ? `claude --model ${provider.claudeModel}` : provider.tool === 'codex' ? 'codex exec (ChatGPT sign-in)' : provider.model}...\n`);

    const dir = jobDir;
    // The main model's run, as many times as the check asks for: the same files, the same limits, only the prompt differs.
    const execute = (taskPrompt: string): Promise<RunResult> =>
      provider.tool === 'claude'
        ? runClaude(dir, taskPrompt, provider.claudeModel, log, config.proxyUrl, job.claudeToken, timeoutSec * 1000, undefined, cancel.signal, undefined, [], deadline, (config.idleTimeoutSec ?? 0) * 1000)
        : provider.tool === 'codex'
          ? runCodex({
              cwd: dir,
              prompt: taskPrompt,
              lease: job.codex!,
              scratchDir: config.workDir,
              sandbox: 'danger-full-access',
              onOutput: log,
              proxyUrl: config.proxyUrl,
              timeoutMs: timeoutSec * 1000,
              signal: cancel.signal,
              deadline,
              release: releaseCodex,
            })
          : runOpenAiCompatible(dir, taskPrompt, provider, log, config.proxyUrl, timeoutSec * 1000, cancel.signal);

    // Plan limits and cost, reported before the final status (a job can no longer be touched once it is done). A redo adds to what was already spent.
    let spent: ClaudeReport | undefined;
    const accept = async (run: RunResult): Promise<void> => {
      if ('report' in run && run.report) {
        spent = mergeReports(spent, run.report);
        await client.reportClaudeUsage(job.id, spent!);
      }

      if (run.exitCode !== 0) {
        throw new Error(buildExitFailureMessage(run.exitCode, run.output));
      }
    };

    let result = await execute(prompt);

    await accept(result);

    // A3: the check the model was told to run, run by the worker itself, so it happens whether the model remembered or not. Best-effort: a
    // check that cannot run says so in the result (`unverified`); it never fails a finished run.
    const runVerification = async (): Promise<Verification | null> => {
      clearVerification(dir);
      if (config.verify === false || cancel.signal.aborted) return null;

      try {
        const verification = await verifyJob(dir, { baseline: parcelBaseline, runAs: config.runAs, proxyUrl: config.proxyUrl, timeoutSec: config.verifyTimeoutSec, redact, log, signal: cancel.signal });

        if (verification) {
          writeVerification(dir, verification);
          log(`Check before the pull request: ${verification.status} — ${verification.summary} (${verification.durationSec}s)\n`);
        }

        return verification;
      } catch (verifyError) {
        jlog.warn({ err: verifyError }, 'could not check the result before uploading it');

        return null;
      }
    };

    const firstVerification = await runVerification();

    // The check by a second model (review.ts), when the owner asked for one at launch. Never fails the job: whatever goes wrong with the reviewer ends the
    // check as «unavailable», and that is said in the log and reported to bridge.
    if (job.review && !cancel.signal.aborted) {
      const reviewer = job.review;
      let reviewProvider: ReturnType<typeof resolveProvider> | undefined;
      let reviewProblem = '';

      try {
        reviewProvider = resolveProvider(reviewer.model, process.env, reviewer.provider);
        if (reviewProvider.tool === 'openai-compatible') {
          reviewerKey = reviewProvider.apiKey;
          if (reviewProvider.supportsTools === false) reviewProblem = `${reviewProvider.model} does not call functions, so it cannot read the files`;
        } else if (reviewProvider.tool === 'codex') reviewProblem = 'Codex cannot be the reviewer';
        else requireShell();
      } catch (reviewSetupError) {
        reviewProblem = describeFailure(reviewSetupError);
      }

      const reviewerName = reviewProvider?.tool === 'openai-compatible' ? reviewProvider.model : reviewer.model;
      log(`Review by ${reviewerName}: up to ${reviewer.maxRounds} redo${reviewer.maxRounds === 1 ? '' : 'es'} after remarks${provider.tool === 'codex' ? ' (a Codex run cannot be repeated: a verdict only)' : ''}\n`);

      const reviewOnce = async (verification: Verification | null): Promise<ReviewVerdict | null> => {
        if (reviewProblem || !reviewProvider) {
          log(`Review: the reviewer cannot be run — ${redact(reviewProblem || 'no provider')}\n`);

          return null;
        }

        let copy: string | undefined;

        try {
          const changes = describeChangesForReview(parcel, collectResult(dir, redact, undefined, parcel));
          const reviewPrompt = buildReviewPrompt({ task: describeTask(parcel), changes, executorReply: result.output, verification });
          // The reviewer reads a throwaway copy: whatever it writes goes with the copy, so it can say what is wrong but never change the result.
          copy = makeRunDir(config.workDir, `review-${job.id}-`);
          copyForReview(dir, copy);
          shareRunDir(copy, config.runAs);

          const timeoutMs = Math.min(REVIEW_TIMEOUT_SEC, timeoutSec) * 1000;
          const run =
            reviewProvider.tool === 'claude'
              ? await runClaude(copy, reviewPrompt, reviewProvider.claudeModel, () => {}, config.proxyUrl, reviewer.claudeToken, timeoutMs, undefined, cancel.signal, undefined, REVIEWER_CLAUDE_ARGS)
              : await runOpenAiCompatible(copy, reviewPrompt, reviewProvider as Exclude<typeof reviewProvider, { tool: 'claude' | 'codex' }>, () => {}, config.proxyUrl, timeoutMs, cancel.signal, undefined, { readOnly: true });

          if (run.exitCode !== 0) {
            log(`Review: the reviewer failed — ${redact(buildExitFailureMessage(run.exitCode, run.output))}\n`);

            return null;
          }

          const verdict = parseVerdict(run.output);

          if (!verdict) log('Review: the reviewer gave no usable verdict (no JSON object with "verdict": "ok" or "changes")\n');
          else log(`Review: ${verdict.verdict === 'ok' ? 'ok' : `changes asked for (${verdict.issues.length})`} — ${redact(verdict.summary)}\n${verdict.issues.map((issue) => `  - ${redact(issue)}\n`).join('')}`);

          return verdict;
        } catch (reviewError) {
          if (reviewError instanceof CancelledError) throw reviewError;
          log(`Review: the reviewer failed — ${redact(describeFailure(reviewError))}\n`);

          return null;
        } finally {
          if (copy) rmSync(copy, { recursive: true, force: true });
        }
      };

      const outcome = await runReviewLoop(
        {
          maxRounds: reviewer.maxRounds,
          canRework: provider.tool !== 'codex',
          verify: runVerification,
          review: reviewOnce,
          rework: async (remarks, verification) => {
            const redone = await execute(buildReworkPrompt(prompt, remarks, verification));

            await accept(redone);
            result = redone;
          },
          log,
          aborted: () => cancel.signal.aborted,
        },
        firstVerification,
      );

      const summary = summariseReview(outcome.state, outcome.rounds, outcome.last, reviewerName, reviewProblem || undefined);

      log(`Review ended: ${outcome.state}${outcome.rounds > 0 ? `, ${outcome.rounds} redo` : ''}\n`);

      try {
        await client.reportReview(job.id, { state: outcome.state, rounds: outcome.rounds, summary: redact(summary) });
      } catch (reportError) {
        jlog.warn({ err: reportError }, 'could not report how the review ended');
      }
    }

    // Best-effort, like usage: questions are a convenience and must never fail a finished run.
    const questions = extractQuestions(result.output);
    if (questions.length > 0) {
      try {
        await client.reportQuestions(job.id, questions);
        log(`Open questions reported: ${questions.length}\n`);
      } catch (questionsError) {
        jlog.warn({ err: questionsError }, 'could not report open questions');
      }
    }

    const { files: resultFiles, assets: resultAssets, skipped: resultSkipped } = collectResult(jobDir, redact, log, downloadedParcel);

    if (cancel.signal.aborted) throw new CancelledError();

    const plainResult = buildResultParcel(parcel, resultFiles, resultAssets);
    // Encrypted for the owner when the job asked for it: bridge then only ever stores ciphertext of the result.
    const resultBuffer = job.resultPublicKey ? encryptBuffer(plainResult, job.resultPublicKey) : plainResult;

    log(`Uploading result parcel (${resultFiles.length} files, ${resultAssets.length} binary assets${resultSkipped.length > 0 ? `, ${resultSkipped.length} unreadable skipped` : ''})...\n`);
    await client.uploadResult(job.id, resultFilename(job), resultBuffer);

    jlog.info('succeeded');
  } catch (error) {
    // A run that was stopped or timed out still cost tokens; report before the status makes the job terminal.
    const failedReport = (error as { report?: ClaudeReport } | null)?.report;
    if (failedReport) {
      try {
        await client.reportClaudeUsage(job.id, failedReport);
      } catch (usageError) {
        jlog.warn({ err: usageError }, 'could not report usage of a run that did not finish');
      }
    }

    if (shutdownRequested) {
      log(`Failed: ${SHUTDOWN_FAILURE_MESSAGE}\n`);
      jlog.warn('stopped by worker shutdown');

      try {
        await client.updateStatus(job.id, 'failed', SHUTDOWN_FAILURE_MESSAGE, 'shutdown');
      } catch (statusError) {
        jlog.error({ err: statusError }, 'additionally failed to report failure status');
      }
    } else if (error instanceof CancelledError) {
      log('Stopped by the owner.\n');
      jlog.info('cancelled');

      try {
        await client.updateStatus(job.id, 'cancelled');
      } catch (statusError) {
        jlog.error({ err: statusError }, 'could not confirm the stop to bridge');
      }
    } else {
      if ((error instanceof ClaudeRunError || error instanceof CodexRunError) && /timed out/.test(error.message) && jobDir && downloadedParcel) {
        // Best-effort: names of what changed, and those files kept as a partial result; never fails the report.
        try {
          const base = downloadedParcel;
          const redactedBase = { files: base.files.map((f) => ({ ...f, content: redact(f.content) })), assets: base.assets };
          const collected = collectResult(jobDir, redact, undefined, base);
          const names = changedFiles(redactedBase, collected);
          log(redact(describeChangedFiles(names)));

          if (names.length > 0) {
            const plainPartial = buildResultParcel(base, collected.files, collected.assets);
            const partialBuffer = job.resultPublicKey ? encryptBuffer(plainPartial, job.resultPublicKey) : plainPartial;
            await client.uploadPartialResult(job.id, partialResultFilename(job), partialBuffer);
            log('Partial result saved.\n');
          }
        } catch (collectError) {
          if (collectError instanceof ResultTooLargeError) log(redact(`Partial result not saved: ${collectError.message}\n`));
          jlog.warn({ err: collectError }, 'could not list or save the files changed before the time limit');
        }
      }
      const message = redact(describeFailure(error));
      log(`Failed: ${message}\n`);
      jlog.error({ err: error }, 'failed');

      try {
        await client.updateStatus(job.id, 'failed', message, isNetworkFailure(error) ? 'network' : undefined);
      } catch (statusError) {
        jlog.error({ err: statusError }, 'additionally failed to report failure status');
      }
    }
  } finally {
    // The job ended before its Codex run did anything with the sign-in: hand it back unchanged, so it is not busy until the lease lapses.
    await releaseCodex({ authJson: null, failure: null });
    clearInterval(flushInterval);
    clearInterval(cancelPoll);

    clearInterval(heartbeatInterval);
    if (graceTimer) clearTimeout(graceTimer);
    options.shutdown?.removeEventListener('abort', onShutdown);
    options.forceShutdown?.removeEventListener('abort', hardStop);
    // Bounded: a bridge that does not answer must not keep a finished worker from heartbeating and claiming.
    let drainTimer: NodeJS.Timeout | undefined;
    const drained = await Promise.race([
      drainLog().then(() => true),
      new Promise<false>((resolve) => {
        drainTimer = setTimeout(() => resolve(false), options.logDrainMs ?? LOG_DRAIN_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(drainTimer);
    if (!drained) {
      drainGivenUp = true;
      const unsentChars = inFlightChars + pendingLog.length;
      jlog.warn({ unsentChars }, `gave up forwarding the job log to bridge: ${unsentChars} chars left unsent`);
    }
    if (jobDir) {
      try {
        rmSync(jobDir, { recursive: true, force: true });
      } catch (err) {
        jlog.warn({ err, jobDir }, 'could not remove job dir');
      }
    }
  }
}

// The secrets inside a Codex sign-in (its tokens), so none of them can reach bridge's job log.
export function codexTokens(authJson: string | null | undefined): string[] {
  if (!authJson) return [];
  try {
    const tokens = (JSON.parse(authJson) as { tokens?: Record<string, unknown> }).tokens ?? {};
    return ['access_token', 'refresh_token', 'id_token'].map((key) => tokens[key]).filter((value): value is string => typeof value === 'string' && value.length >= 8);
  } catch {
    return [];
  }
}
