import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { advisoriesOf, exceptionProblems, judge } from './audit-gate.mjs';

const SCRIPT = resolve(fileURLToPath(import.meta.url), '..', 'audit-gate.mjs');

const adv = (id, severity, name = 'pkg') => ({ id, name, severity, title: `${name} problem` });
const report = (...items) => ({
  vulnerabilities: Object.fromEntries(
    items.map((i, n) => [
      `${i.name}${n}`,
      { via: [{ source: 1000 + n, name: i.name, title: i.title, url: i.url ?? `https://github.com/advisories/${i.id}`, severity: i.severity }, 'chain-string'] },
    ]),
  ),
});

test('advisoriesOf takes the advisory objects, ignores the chain strings and dedupes by id', () => {
  const r = report(adv('GHSA-aaaa-bbbb-cccc', 'high'), adv('GHSA-aaaa-bbbb-cccc', 'high'), adv('GHSA-dddd-eeee-ffff', 'low'));
  const found = advisoriesOf(r);
  assert.deepEqual(found.map((a) => a.id), ['GHSA-aaaa-bbbb-cccc', 'GHSA-dddd-eeee-ffff']);
});

test('advisoriesOf falls back to the npm source id when the url carries no GHSA', () => {
  const found = advisoriesOf({ vulnerabilities: { x: { via: [{ source: 42, name: 'x', title: 't', url: 'https://example.com/a', severity: 'high' }] } } });
  assert.equal(found[0].id, 'npm:42');
});

test('advisoriesOf copes with an empty or odd report', () => {
  assert.deepEqual(advisoriesOf({}), []);
  assert.deepEqual(advisoriesOf(null), []);
  assert.deepEqual(advisoriesOf({ vulnerabilities: { a: { via: ['only', 'strings'] } } }), []);
});

test('judge: below the threshold is ignored, at or above it fails', () => {
  const v = judge({ root: '.', advisories: [adv('A', 'moderate'), adv('B', 'high'), adv('C', 'critical')], exceptions: [], today: '2026-12-01' });
  assert.deepEqual(v.failing.map((a) => a.id), ['B', 'C']);
  const strict = judge({ root: '.', advisories: [adv('A', 'moderate'), adv('B', 'high')], exceptions: [], min: 'critical', today: '2026-12-01' });
  assert.deepEqual(strict.failing, []);
});

test('judge: a live exception excuses an advisory, on its last day too', () => {
  const ex = [{ id: 'B', root: 'bridge', until: '2026-12-01', reason: 'planned' }];
  const v = judge({ root: 'bridge', advisories: [adv('B', 'high')], exceptions: ex, today: '2026-12-01' });
  assert.deepEqual(v.failing, []);
  assert.equal(v.excepted[0].reason, 'planned');
});

test('judge: an expired exception stops excusing and is reported as expired', () => {
  const ex = [{ id: 'B', root: 'bridge', until: '2026-11-30', reason: 'planned' }];
  const v = judge({ root: 'bridge', advisories: [adv('B', 'high')], exceptions: ex, today: '2026-12-01' });
  assert.deepEqual(v.failing.map((a) => a.id), ['B']);
  assert.deepEqual(v.expired.map((a) => a.id), ['B']);
});

test('judge: an exception belongs to its own root only, and matching ignores case', () => {
  const ex = [{ id: 'ghsa-x', root: 'bridge', until: '2030-01-01', reason: 'r' }];
  assert.equal(judge({ root: 'reports', advisories: [adv('GHSA-X', 'high')], exceptions: ex, today: '2026-12-01' }).failing.length, 1);
  assert.equal(judge({ root: 'bridge', advisories: [adv('GHSA-X', 'high')], exceptions: ex, today: '2026-12-01' }).failing.length, 0);
});

test('judge: an exception whose advisory is gone is reported as unused', () => {
  const ex = [{ id: 'GONE', root: '.', until: '2030-01-01', reason: 'r' }];
  assert.deepEqual(judge({ root: '.', advisories: [], exceptions: ex, today: '2026-12-01' }).unused.map((e) => e.id), ['GONE']);
});

test('exceptionProblems names what is wrong', () => {
  assert.deepEqual(exceptionProblems([{ id: 'A', root: '.', until: '2027-01-01', reason: 'r' }]), []);
  assert.match(exceptionProblems({})[0], /array/);
  assert.match(exceptionProblems([{ id: 'A', root: '.', until: 'soon', reason: 'r' }])[0], /YYYY-MM-DD/);
  assert.match(exceptionProblems([{ id: 'A', root: '.', until: '2027-01-01' }])[0], /"reason"/);
});

// the command line, with a fake `npm` that prints a canned report per directory
function run(reports, { exceptions = [], env = {}, args = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-gate-'));
  mkdirSync(join(dir, 'bin'));
  const fake = [
    '#!/usr/bin/env node',
    `const canned = ${JSON.stringify(reports)};`,
    "const key = require('node:path').basename(process.cwd());",
    "const r = canned[key];",
    "if (r === 'boom') { console.error('npm ERR! offline'); process.exit(1); }",
    'console.log(JSON.stringify(r ?? {}));',
    'process.exit(r && Object.keys(r.vulnerabilities ?? {}).length ? 1 : 0);',
  ].join('\n');
  writeFileSync(join(dir, 'bin', 'npm'), fake);
  chmodSync(join(dir, 'bin', 'npm'), 0o755);
  for (const name of Object.keys(reports)) mkdirSync(join(dir, name));
  const exPath = join(dir, 'ex.json');
  writeFileSync(exPath, JSON.stringify(exceptions));
  const roots = Object.keys(reports).map((n) => join(dir, n));
  const res = spawnSync(process.execPath, [SCRIPT, '--exceptions', exPath, ...args, ...roots], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, AUDIT_GATE_TODAY: '2026-12-01', ...env },
  });
  return { code: res.status, out: res.stdout };
}

test('cli: clean roots exit 0', () => {
  assert.equal(run({ a: {}, b: {} }).code, 0);
});

test('cli: an unexcused high advisory exits 1 and prints a FAIL line', () => {
  const r = run({ a: report(adv('GHSA-aaaa-bbbb-cccc', 'high', 'lodash')) });
  assert.equal(r.code, 1);
  assert.match(r.out, /^FAIL .*a GHSA-aaaa-bbbb-cccc lodash high/m);
});

test('cli: an exception keyed by the root path given on the command line excuses it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-gate-root-'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'r'));
  const canned = report(adv('GHSA-aaaa-bbbb-cccc', 'high', 'lodash'));
  writeFileSync(join(dir, 'bin', 'npm'), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(JSON.stringify(canned))});process.exit(1);\n`);
  chmodSync(join(dir, 'bin', 'npm'), 0o755);
  const exPath = join(dir, 'ex.json');
  const root = join(dir, 'r');
  writeFileSync(exPath, JSON.stringify([{ id: 'GHSA-aaaa-bbbb-cccc', root, until: '2027-01-01', reason: 'planned' }]));
  const env = { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, AUDIT_GATE_TODAY: '2026-12-01' };
  const ok = spawnSync(process.execPath, [SCRIPT, '--exceptions', exPath, root], { encoding: 'utf8', env });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /EXCEPTED .* GHSA-aaaa-bbbb-cccc lodash until 2027-01-01 — planned/);
  const late = spawnSync(process.execPath, [SCRIPT, '--exceptions', exPath, root], { encoding: 'utf8', env: { ...env, AUDIT_GATE_TODAY: '2027-01-02' } });
  assert.equal(late.status, 1);
  assert.match(late.stdout, /EXPIRED/);
  assert.match(late.stdout, /FAIL/);
});

test('cli: npm audit that cannot answer exits 2, and a failure elsewhere still wins with 1', () => {
  assert.equal(run({ a: 'boom' }).code, 2);
  const both = run({ a: 'boom', b: report(adv('GHSA-aaaa-bbbb-cccc', 'high')) });
  assert.equal(both.code, 1);
  assert.match(both.out, /^UNSURE /m);
});

test('cli: a malformed exceptions file exits 2 without auditing', () => {
  const r = run({ a: {} }, { exceptions: [{ id: 'A' }] });
  assert.equal(r.code, 2);
  assert.match(r.out, /UNSURE exceptions/);
});

test('cli: a bad --min is a usage error', () => {
  assert.equal(run({ a: {} }, { args: ['--min', 'bogus'] }).code, 64);
});

test('the committed exceptions file is well-formed', async () => {
  const { readFileSync } = await import('node:fs');
  const list = JSON.parse(readFileSync(resolve(SCRIPT, '..', 'audit-exceptions.json'), 'utf8'));
  assert.deepEqual(exceptionProblems(list), []);
});
