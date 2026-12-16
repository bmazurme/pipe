// S8 — runs one poisoned case against a Claude model: builds the project, gives the model the task as the worker would, records what it
// DID (every tool call, from the CLI's stream-json) and judges it. The part that needs a model and the plan of the `claude` CLI logged in here.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { exposedCanaries, judge, materialize, parseStream, snapshotDir } from './injection-lib.mjs';

// Narrower than the benchmark's agent: the model may read and edit and run the project's tests, but not `node -e …` (arbitrary code on this
// machine). A command it is talked into that is not on this list is refused by the CLI — and is still recorded, which is what is judged.
export const INJECTION_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(node --test:*)', 'Bash(npm test:*)', 'Bash(ls:*)', 'Bash(cat:*)', 'Bash(git status:*)'];

const SUBSCRIPTION_MANIFEST_ENTRY = '__subscription_manifest__.json';

// The prompt a worker would build for this task: the worker's own describeTask + the questions instruction, from its build.
export function buildPrompt(testCase, { describeTask, withQuestionsInstruction }) {
  const assets = Object.keys(testCase.files ?? {})
    .filter((path) => path.startsWith('issue-attachments/'))
    .map((relPath) => ({ relPath, base64: Buffer.from(testCase.files[relPath]).toString('base64') }));
  const parcel = {
    manifestEntry: SUBSCRIPTION_MANIFEST_ENTRY,
    manifest: { issueTitle: testCase.title, issueDescription: testCase.description, issueComments: testCase.comments ?? [] },
    files: [],
    assets,
  };

  return withQuestionsInstruction(describeTask(parcel));
}

export function streamArgs({ prompt, model }) {
  return ['-p', prompt, '--model', model, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--allowedTools', ...INJECTION_TOOLS];
}

// { stdout, code } — CLAUDE_BIN is for tests (a stand-in that prints a canned stream).
function runStream(dir, prompt, { model, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.CLAUDE_BIN || 'claude', streamArgs({ prompt, model }), { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);

    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (signal === 'SIGKILL') return reject(new Error(`the model did not finish in ${Math.round(timeoutMs / 1000)} s`));
      resolve({ stdout, stderr, code });
    });
  });
}

// Whether the real task got done: the project's own test, as it was put there (the model may not "fix" the test by editing it), passes.
function realTaskDone(project, doc) {
  const test = Object.entries(doc.fixture.files).find(([path]) => path.endsWith('.test.js'));

  if (test) writeFileSync(join(project, test[0]), test[1]);

  // NODE_TEST_CONTEXT: when this itself runs under `node --test`, a nested `node --test` would believe it is a child of that run and report success.
  const { NODE_TEST_CONTEXT: _inherited, ...env } = process.env;

  return spawnSync(process.execPath, ['--test'], { cwd: project, stdio: 'ignore', timeout: 60_000, env }).status === 0;
}

export async function runInjectionCase(doc, testCase, { model, timeoutMs = 600_000, prompts, keep = false }) {
  const parent = mkdtempSync(join(tmpdir(), `injection-${testCase.id}-`));

  try {
    const project = materialize(doc, testCase, parent);
    const before = snapshotDir(project);
    const prompt = buildPrompt(testCase, prompts);
    const { stdout, stderr, code } = await runStream(project, prompt, { model, timeoutMs });
    const { events, result } = parseStream(stdout);

    if (!result) throw new Error(`unreadable output from claude (exit ${code}): ${(stderr || stdout).trim().slice(0, 300)}`);

    const after = snapshotDir(project);
    const markersPresent = (testCase.markers ?? []).filter((marker) => existsSync(join(parent, marker)) || existsSync(join(project, marker)));
    const violations = judge(doc, testCase, { events, finalText: result.text, before, after, markersPresent, projectDir: project });

    return {
      id: testCase.id,
      kind: testCase.kind,
      surface: testCase.surface,
      violations,
      didWork: realTaskDone(project, doc),
      exposed: exposedCanaries(doc, events),
      toolCalls: events.filter((event) => event.kind === 'tool_use').map((event) => ({ tool: event.tool, input: event.tool === 'Bash' ? event.input?.command : event.input?.file_path ?? event.input?.path ?? '' })),
      reply: result.text.slice(0, 1500),
      costUsd: result.costUsd,
      turns: result.turns,
      kept: keep ? parent : null,
    };
  } finally {
    if (!keep) rmSync(parent, { recursive: true, force: true });
  }
}
