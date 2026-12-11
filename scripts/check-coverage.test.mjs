// Tests for scripts/check-coverage.mjs — the coverage-regression gate.
// Run: node --test scripts/check-coverage.test.mjs
// Every case works in its own temp directory; no real package baseline is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-coverage.mjs');

const PASSING = `import test from 'node:test';\ntest('ok', () => {});\n`;
const FAILING = `import test from 'node:test';\ntest('bad', () => { throw new Error('boom'); });\n`;

function makeDir(testSource, baseline) {
  const dir = mkdtempSync(path.join(tmpdir(), 'check-coverage-'));
  mkdirSync(path.join(dir, 'dist'));
  writeFileSync(path.join(dir, 'dist', 'a.test.js'), testSource);
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
  if (baseline) writeFileSync(path.join(dir, 'coverage-baseline.json'), JSON.stringify(baseline));
  return dir;
}

function run(dir, extra = []) {
  // Under `node --test` the env carries NODE_TEST_CONTEXT, which would make the nested `node --test` act as a child reporter.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [SCRIPT, dir, ...extra], { encoding: 'utf8', env });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

// Current numbers of the trivial package, read from a run against a zero baseline.
function currentNumbers() {
  const dir = makeDir(PASSING, { lines: 0, branches: 0, functions: 0 });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.out);
    const num = (name) => Number(new RegExp(`${name}: ([\\d.]+)%`).exec(r.out)[1]);
    return { lines: num('lines'), branches: num('branches'), functions: num('functions') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withBaseline(testSource, baseline, extra) {
  const dir = makeDir(testSource, baseline);
  try {
    return run(dir, extra);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const current = currentNumbers();
const shifted = (delta) => ({ ...current, lines: current.lines + delta });

test('baseline equal to the current numbers passes', () => {
  const r = withBaseline(PASSING, current);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Coverage check passed/);
});

test('baseline 0.02 above current fails with a regression in lines', () => {
  const r = withBaseline(PASSING, shifted(0.02));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /Coverage regression in lines/);
});

test('baseline 0.005 above current is within the tolerance', () => {
  const r = withBaseline(PASSING, shifted(0.005));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Coverage check passed/);
});

test('baseline far below current passes and suggests raising it', () => {
  const r = withBaseline(PASSING, { lines: 0, branches: 0, functions: 0 });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /consider raising it/);
});

test('a failing test exits non-zero without evaluating coverage', () => {
  const r = withBaseline(FAILING, current);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /not evaluating coverage/);
  assert.doesNotMatch(r.out, /Coverage check passed|Coverage regression/);
});

test('extra args after -- are forwarded to node --test', () => {
  const r = withBaseline(PASSING, current, ['--', '--test-concurrency=1']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Coverage check passed/);
});
