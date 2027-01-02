#!/usr/bin/env node
import { Command } from 'commander';

import { addCommand, listCommand, removeCommand } from './commands/add.js';
import { loginCommand } from './commands/login.js';
import { loginGitlabCommand } from './commands/loginGitlab.js';
import { loginApiKeyCommand } from './commands/loginApiKey.js';
import { generateKeysCommand } from './commands/generateKeys.js';
import { agentRunnerCommand } from './commands/agentRunner.js';
import { pushCommand } from './commands/push.js';
import { pullCommand } from './commands/pull.js';
import { pushIssueCommand } from './commands/pushIssue.js';
import { pullIssueCommand } from './commands/pullIssue.js';
import { gitlabWorkerCommand } from './commands/gitlabWorker.js';
import { inboxCommand } from './commands/inbox.js';
import { recallCommand } from './commands/recall.js';
import { jobsCommand } from './commands/jobs.js';
import { jobLogCommand } from './commands/jobLog.js';
import { questionsCommand } from './commands/questions.js';
import { cancelJobCommand } from './commands/cancelJob.js';
import { retryJobCommand } from './commands/retryJob.js';
import { doctorCommand } from './commands/doctor.js';
import { log, setVerbose } from './log.js';
import { setupProxy } from '@pipe/protocol/proxy';

setupProxy({ log: (msg) => log.info(msg) });

const program = new Command();

program
  .name('sync-cli')
  .description(
    'Syncs a JS/TS project tree with another machine through bridge storage, ' +
      'swapping real values for dictionary keys on the way out and back on the way in.',
  )
  .option('-v, --verbose', 'show debug-level output')
  .hook('preAction', (thisCommand) => {
    setVerbose(Boolean(thisCommand.opts().verbose));
  });

program
  .command('login [refreshToken]')
  .description('Store bridge\'s refresh token ("-" or no argument reads it from stdin; copy the bridgeRefreshToken cookie value after signing in via a browser)')
  .action(loginCommand);

program
  .command('login-api-key [apiKey]')
  .description(
    'Store a bridge personal API key (mint one from bridge\'s Profile page → API keys) — ' +
      'preferred over "login" for an unattended machine, since it does not impersonate a human session',
  )
  .action(loginApiKeyCommand);

program
  .command('add <name> <path> [dictionary]')
  .description('Track a project folder under <name>; omit dictionary for a project that never de-/anonymizes (e.g. agent-runner)')
  .action(addCommand);

program
  .command('remove <name>')
  .description('Stop tracking a project')
  .action(removeCommand);

program
  .command('list')
  .description('List tracked projects with their last push time')
  .option('--json', 'print the projects as JSON')
  .action((options) => listCommand(options));

program
  .command('doctor [name]')
  .description('Check config, project paths, dictionaries, key files and bridge/GitLab credentials (local only, no network)')
  .action(doctorCommand);

program
  .command('push <name>')
  .description('Transform (value->key) and upload a tracked project to bridge')
  .option('-f, --force', 'push even if content hash is unchanged')
  .option('--strict', 'abort instead of just warning when the leak scan finds something')
  .option('--dry-run', 'show files, size, hash and leak findings without uploading')
  .action((name, options) => pushCommand(name, options));

program
  .command('pull <name>')
  .description('Download and transform (key->value) the latest push for a tracked project')
  .option('-f, --force', 'pull even with a dirty git tree / unchanged hash')
  .action((name, options) => pullCommand(name, options));

program
  .command('login-gitlab [token]')
  .description('Store a GitLab personal access token, used by push-issue to read issue title/description')
  .action(loginGitlabCommand);

program
  .command('push-issue <name> <projectId> <iid>')
  .description(
    'Transform and upload a tracked project as a parcel addressed to one GitLab issue ' +
      '(${projectId}-${iid}.subscription.zip), compatible with reports\' Subscription module',
  )
  .option('--strict', 'abort instead of just warning when the leak scan finds something')
  .option('--dry-run', 'show files, parcel name, encryption and leak findings without uploading')
  .option('--note <text>', 'private instruction for the agent, carried in the parcel only (not posted to GitLab)')
  .option('--run <model>', 'queue a worker job on bridge for this parcel (sonnet|opus|haiku|gpt|deepseek|qwen)')
  .option(
    '--with-history',
    "with --run: mix in the outcomes of earlier worker runs of this issue, so the new run does not repeat their dead end",
  )
  .option(
    '--notify',
    'with --run: bridge sends a Telegram message when the job ends (the deployment owner only)',
  )
  .option('--context <id>', 'with --run: attach a saved Context (its id is shown on the Context page) to the queued job')
  .option(
    '--timeout <minutes>',
    'with --run: time limit for this job, 5–240 minutes (default: the worker\'s own job timeout)',
  )
  .option(
    '--wait <seconds>',
    'with --run: follow the queued job every <seconds>, pull the result when it succeeds, exit 1 if it fails or is cancelled',
  )
  .option(
    '--fallback <models>',
    'with --run: comma-separated spare models, tried in order when the provider refuses or runs out (up to 3)',
  )
  .option(
    '--review <model>',
    'with --run: a second model checks the result (sonnet|opus|haiku|gpt|deepseek|qwen, not the --run model); remarks send the main model back to redo it',
  )
  .option(
    '--review-rounds <n>',
    'with --review: how many times the main model may redo the work after remarks, 0–3 (default: bridge\'s 1)',
  )
  .option(
    '--at <when>',
    'with --run: do not start the job before this time — HH:MM (next occurrence, local time) or +<n>h / +<n>m, at most 7 days ahead; not with --wait',
  )
  .action((name, projectId, iid, options) => pushIssueCommand(name, projectId, iid, options));

program
  .command('pull-issue <name> <projectId> <iid>')
  .description(
    'Download and transform the latest parcel addressed to one GitLab issue, ' +
      'compatible with reports\' Subscription module',
  )
  .option('-f, --force', 'pull even with a dirty git tree')
  .option(
    '--dry-run',
    'list the files the result would add or change (new/changed/unchanged) without writing anything or deleting the parcel from bridge',
  )
  .option('-w, --watch <seconds>', 'keep polling every <seconds> until the result appears, then notify and exit')
  .option('--checkout', "check out the task's own branch (from the parcel's manifest) before writing the result")
  .option(
    '--comment <text>',
    'after pulling, post this note on the GitLab issue ({{branch}} is replaced with the result branch)',
  )
  .action((name, projectId, iid, options) => pullIssueCommand(name, projectId, iid, options));

program
  .command('gitlab-worker <name>')
  .description(
    'Poll GitLab for open issues assigned to you on this project, and push-issue each one not already sent, ' +
      'without having to type the issue id by hand',
  )
  .option('-w, --watch <seconds>', 'keep polling every <seconds> instead of a single pass')
  .option('--strict', 'skip (instead of just warning on) an issue whose leak scan finds something')
  .option('--label <name>', 'only push assigned issues that carry this GitLab label')
  .option('--run <model>', 'queue a worker job on bridge for each pushed issue (sonnet|opus|haiku|gpt|deepseek|qwen)')
  .action((name, options) => gitlabWorkerCommand(name, options));

program
  .command('inbox')
  .description('List parcels waiting in bridge storage without downloading (and so without deleting) them')
  .option('--channel <channel>', 'only this channel, e.g. "issue"')
  .option('--direction <direction>', 'only "result" or "outbound" parcels')
  .option('--json', 'print the raw list as JSON')
  .action((options) => inboxCommand(options));

program
  .command('recall <projectId> <iid>')
  .description('Delete an issue parcel still waiting in bridge (not yet taken by an agent); never touches result parcels')
  .option('-y, --yes', 'do not ask for confirmation')
  .action((projectId, iid, options) => recallCommand(projectId, iid, options));

program
  .command('jobs')
  .description('List recent worker jobs: id, status, model, task, age, worker and the first line of an error')
  .option('--status <status>', 'only jobs with this status, e.g. "failed"')
  .option('--limit <n>', 'how many of the newest jobs to fetch (default 20, max 200)')
  .option('--json', 'print the list as JSON')
  .action((options) => jobsCommand(options));

program
  .command('job-log <jobId>')
  .description("Print a worker job's log and status; --follow streams new text until the job finishes (exit 1 if it failed)")
  .option('--tail <n>', 'print only the last N lines (default 200, 0 = the whole log)')
  .option('-f, --follow', 'keep polling and print new log text until the job is succeeded, failed or cancelled')
  .option('--interval <sec>', 'with --follow: seconds between polls (default 5)')
  .action(async (jobId, options) => {
    process.exitCode = await jobLogCommand(jobId, options);
  });

program
  .command('questions')
  .description('List the open questions worker runs asked (what the Questions page shows)')
  .option('--all', 'also list archived cards (every question resolved)')
  .option('--json', 'print the raw list as JSON')
  .action((options) => questionsCommand(options));

program
  .command('cancel-job <jobId>')
  .description('Stop a worker job queued with push-issue --run: a queued job is cancelled, a running one is asked to stop')
  .option('--force', 'ask bridge to force-stop a running job')
  .option('-y, --yes', 'do not ask for confirmation')
  .action((jobId, options) => cancelJobCommand(jobId, options));

program
  .command('retry-job <jobId>')
  .description('Run a finished worker job again from its stored source parcel, optionally with another model or time limit')
  .option('--model <model>', 'run the new job with this model')
  .option('--timeout <min>', 'time limit in whole minutes, 5-240')
  .action((jobId, options) => retryJobCommand(jobId, options));

program
  .command('generate-keys <name>')
  .description(
    'Generate an RSA-4096 keypair at the project\'s publicKeyPath/privateKeyPath, for push-issue/pull-issue encryption',
  )
  .option('-f, --force', 'overwrite existing key files')
  .action((name, options) => generateKeysCommand(name, options));

program
  .command('agent-runner <name>')
  .description(
    'Poll bridge for GitLab-issue parcels, run Claude Code on each in an isolated git worktree, ' +
      'push before/after commits to the branch on origin, and push the result back to bridge. ' +
      'No dictionary is used here — de-/anonymization stays reports\' responsibility.',
  )
  .option('-w, --watch <seconds>', 'keep polling every <seconds> instead of a single pass')
  .option(
    '--review',
    'pause before each dispatch to review/edit the issue and pick a model — not compatible with --watch',
  )
  .action((name, options) => agentRunnerCommand(name, options));

// fetch() wraps every network-level failure (DNS, TCP, TLS, proxy) as a bare
// "TypeError: fetch failed" — the actual reason only shows up in `.cause`,
// possibly nested (a proxy failure's cause is itself another error).
function describeError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;

  while (current) {
    parts.push(current instanceof Error ? current.message : String(current));
    current = current instanceof Error ? current.cause : undefined;
  }

  return parts.join('\n  caused by: ');
}

program.parseAsync(process.argv).catch((error: unknown) => {
  log.error(describeError(error));
  process.exitCode = 1;
});
