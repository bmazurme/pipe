import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { HELP_TEXT, parseArgs } from './args.js';

describe('parseArgs --job-log', () => {
  it('parses --job-log with an optional --lines count', () => {
    const options = parseArgs(['--job-log', '402:6', '--lines', '20']);
    assert.equal(options.jobLogKey, '402:6');
    assert.equal(options.jobLogLines, 20);
  });

  it('leaves the line count unset when only --job-log is given', () => {
    assert.equal(parseArgs(['--job-log', '402:6']).jobLogLines, undefined);
  });

  it('requires a task key', () => {
    assert.throws(() => parseArgs(['--job-log']), /--job-log expects a task key/);
  });

  it('rejects --lines without --job-log', () => {
    assert.throws(() => parseArgs(['--lines', '20']), /--lines only applies together with --job-log/);
  });

  it('rejects a line count that is not a positive whole number', () => {
    assert.throws(() => parseArgs(['--job-log', '402:6', '--lines', '0']), /positive whole number/);
    assert.throws(() => parseArgs(['--job-log', '402:6', '--lines', '2.5']), /positive whole number/);
    assert.throws(() => parseArgs(['--job-log', '402:6', '--lines']), /--lines expects a number of lines/);
  });

  it('documents it in HELP_TEXT', () => {
    assert.match(HELP_TEXT, /--job-log <projectId:iid>/);
    assert.match(HELP_TEXT, /--lines <n>/);
  });
});

describe('parseArgs', () => {
  it('maps each flag to its StatusPaths key', () => {
    const options = parseArgs([
      '--sync-state', '/a.json',
      '--sync-agent-state', '/b.json',
      '--gitlab-worker-state', '/c.json',
      '--reports-state', '/d.json',
    ]);

    assert.deepEqual(options.paths, {
      syncState: '/a.json',
      syncAgentState: '/b.json',
      gitlabWorkerState: '/c.json',
      reportsState: '/d.json',
    });
  });

  // Regression: an unknown flag (a typo, e.g. "--jsno") used to be silently
  // ignored, printing a plain-text report for what looked like a --json
  // request with no indication anything was wrong.
  it('rejects an unknown flag instead of silently ignoring it', () => {
    assert.throws(() => parseArgs(['--unknown', 'x', '--reports-state', '/d.json']), /Unknown option: --unknown/);
  });

  it('throws when a known flag is missing its path argument', () => {
    assert.throws(() => parseArgs(['--sync-state']), /expects a path argument/);
  });

  it('parses --json, --filter and --watch', () => {
    const options = parseArgs(['--json', '--filter', '402:6', '--watch', '30']);

    assert.equal(options.json, true);
    assert.equal(options.filter, '402:6');
    assert.equal(options.watchSeconds, 30);
  });

  it('parses -h/--help', () => {
    assert.equal(parseArgs(['--help']).help, true);
    assert.equal(parseArgs(['-h']).help, true);
    assert.equal(parseArgs([]).help, false);
  });

  it('parses --log <key>', () => {
    assert.equal(parseArgs(['--log', '402:6']).logKey, '402:6');
    assert.equal(parseArgs([]).logKey, undefined);
  });

  it('throws when --log is missing its key argument', () => {
    assert.throws(() => parseArgs(['--log']), /expects a task key/);
  });

  it('rejects a non-positive --watch value', () => {
    assert.throws(() => parseArgs(['--watch', '0']), /positive number of seconds/);
    assert.throws(() => parseArgs(['--watch', 'soon']), /positive number of seconds/);
  });

  it('parses --live, defaulting to false', () => {
    assert.equal(parseArgs(['--live']).live, true);
    assert.equal(parseArgs([]).live, false);
  });

  it('parses --notify', () => {
    assert.equal(parseArgs(['--notify']).notify, true);
    assert.equal(parseArgs([]).notify, false);
  });

  it('parses --next', () => {
    assert.equal(parseArgs(['--next']).next, true);
    assert.equal(parseArgs([]).next, false);
  });

  it('parses --brief and --recent-hours', () => {
    assert.equal(parseArgs(['--brief']).brief, true);
    assert.equal(parseArgs([]).brief, false);
    assert.equal(parseArgs(['--brief', '--recent-hours', '48']).recentHours, 48);
    assert.equal(parseArgs([]).recentHours, undefined);
  });

  it('rejects a non-positive --recent-hours value', () => {
    assert.throws(() => parseArgs(['--recent-hours', '0']), /positive number of hours/);
    assert.throws(() => parseArgs(['--recent-hours', 'soon']), /positive number of hours/);
  });

  it('parses --pull/--retry/--publish into one action, plus --yes/--dry-run/--project/--reports-url', () => {
    assert.deepEqual(parseArgs(['--pull', '402:6']).action, { kind: 'pull', key: '402:6' });
    assert.deepEqual(parseArgs(['--retry', '402:6']).action, { kind: 'retry', key: '402:6' });
    assert.deepEqual(parseArgs(['--publish', '402:6']).action, { kind: 'publish', key: '402:6' });
    assert.equal(parseArgs([]).action, undefined);

    const options = parseArgs(['--pull', '402:6', '--yes', '--dry-run', '--project', 'bff', '--reports-url', 'http://x']);
    assert.equal(options.yes, true);
    assert.equal(options.dryRun, true);
    assert.equal(options.project, 'bff');
    assert.equal(options.reportsUrl, 'http://x');
  });

  it('parses --recall as a recall action', () => {
    assert.deepEqual(parseArgs(['--recall', '402:6']).action, { kind: 'recall', key: '402:6' });
  });

  it('rejects combining --recall with --retry, naming --recall', () => {
    assert.throws(() => parseArgs(['--recall', '402:6', '--retry', '402:7']), /only one of .*--recall/);
  });

  it('rejects combining two action flags in the same invocation', () => {
    assert.throws(() => parseArgs(['--pull', '402:6', '--retry', '402:7']), /only one of --pull\/--retry\/--publish/);
  });

  it('throws when an action flag is missing its task key', () => {
    assert.throws(() => parseArgs(['--pull']), /expects a task key/);
  });
});

describe('HELP_TEXT', () => {
  it('documents the usage line and the defaults', () => {
    assert.match(HELP_TEXT, /^pipe-status/);
    assert.match(HELP_TEXT, /--stale-after/);
  });
});

describe('--pull-ready', () => {
  it('parses --pull-ready, defaulting to false', () => {
    assert.equal(parseArgs([]).pullReady, false);
    const options = parseArgs(['--pull-ready', '--yes', '--dry-run']);
    assert.equal(options.pullReady, true);
    assert.equal(options.yes, true);
    assert.equal(options.dryRun, true);
  });

  it('rejects combining it with --pull/--retry/--publish in either order', () => {
    assert.throws(() => parseArgs(['--pull-ready', '--pull', '402:6']), /--pull-ready cannot be combined/);
    assert.throws(() => parseArgs(['--retry', '402:6', '--pull-ready']), /--pull-ready cannot be combined/);
  });

  it('documents it in HELP_TEXT', () => {
    assert.match(HELP_TEXT, /--pull-ready/);
  });
});

describe('parseArgs --rerun', () => {
  it('parses --rerun as a rerun action', () => {
    assert.deepEqual(parseArgs(['--rerun', '173:628']).action, { kind: 'rerun', key: '173:628' });
  });

  it('rejects combining --rerun with --retry, naming --rerun', () => {
    assert.throws(() => parseArgs(['--rerun', '173:628', '--retry', '173:629']), /only one of .*--rerun/);
  });

  it('requires a task key', () => {
    assert.throws(() => parseArgs(['--rerun']), /--rerun expects a task key/);
  });
});

describe('parseArgs --jobs', () => {
  it('parses --jobs with an optional --status and --limit', () => {
    const options = parseArgs(['--jobs', '--status', 'failed', '--limit', '5']);
    assert.equal(options.jobs, true);
    assert.equal(options.jobsStatus, 'failed');
    assert.equal(options.jobsLimit, 5);
  });

  it('leaves --jobs off by default', () => {
    const options = parseArgs([]);
    assert.equal(options.jobs, false);
    assert.equal(options.jobsStatus, undefined);
    assert.equal(options.jobsLimit, undefined);
  });

  it('rejects a status that is not a worker job status, listing the valid ones', () => {
    assert.throws(() => parseArgs(['--jobs', '--status', 'done']), /--status expects one of: queued, claimed, running, succeeded, failed, cancelled, got "done"/);
  });

  it('requires a status value', () => {
    assert.throws(() => parseArgs(['--jobs', '--status']), /--status expects one of/);
  });

  it('rejects a limit outside 1..200', () => {
    assert.throws(() => parseArgs(['--jobs', '--limit', '0']), /--limit expects a whole number from 1 to 200/);
    assert.throws(() => parseArgs(['--jobs', '--limit', '201']), /--limit expects a whole number from 1 to 200/);
    assert.throws(() => parseArgs(['--jobs', '--limit', '2.5']), /--limit expects a whole number/);
  });

  it('refuses --status or --limit without --jobs', () => {
    assert.throws(() => parseArgs(['--status', 'failed']), /--status and --limit only apply together with --jobs/);
    assert.throws(() => parseArgs(['--limit', '5']), /--status and --limit only apply together with --jobs/);
  });

  it('documents the flags in the help text', () => {
    assert.match(HELP_TEXT, /--jobs /);
    assert.match(HELP_TEXT, /--status <s>/);
  });
});
