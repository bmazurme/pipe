import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CAUSES, formatDuration, parseEntry, problemsOf, summarize } from './incident-summary.mjs';

const SCRIPT = resolve(fileURLToPath(import.meta.url), '..', 'incident-summary.mjs');
const REAL_DIR = resolve(SCRIPT, '..', '..', 'docs', 'incidents');

const doc = (meta = {}, body = '## Что сломалось\nx\n') => {
  const m = { title: 'T', started: '2026-11-05T10:00Z', detected: '2026-11-05T10:30Z', resolved: '2026-11-05T12:00Z', cause: 'config', 'detected-by': 'alert', impact: 'degraded', ...meta };
  return `---\n${Object.entries(m).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}`;
};
const entry = (meta, body) => parseEntry(doc(meta, body));

test('parseEntry reads the flat front matter, the body and the follow-up checkboxes', () => {
  const e = entry({}, '## x\n- [ ] one\n- [x] two\n  - [X] three\ntext - [ ] not a box\n');
  assert.equal(e.meta.cause, 'config');
  assert.deepEqual(e.followups.map((f) => [f.done, f.text]), [[false, 'one'], [true, 'two'], [true, 'three']]);
  assert.equal(parseEntry('no front matter'), null);
});

test('parseEntry strips quotes and ignores comments and blank lines in the header', () => {
  const e = parseEntry('---\n# note\n\ntitle: "Quoted title"\n---\nbody');
  assert.equal(e.meta.title, 'Quoted title');
});

test('a complete entry has no problems', () => {
  assert.deepEqual(problemsOf('2026-11-05-x.md', entry()), []);
});

test('problemsOf: file name, missing fields, bad enums and bad times', () => {
  assert.match(problemsOf('notes.md', entry()).join(), /file name must be/);
  assert.match(problemsOf('2026-11-05-x.md', entry({ title: null })).join(), /"title" is missing/);
  assert.match(problemsOf('2026-11-05-x.md', entry({ cause: 'cosmic-rays' })).join(), /"cause" must be one of/);
  assert.match(problemsOf('2026-11-05-x.md', entry({ 'detected-by': 'vibes' })).join(), /"detected-by"/);
  assert.match(problemsOf('2026-11-05-x.md', entry({ impact: 'bad' })).join(), /"impact"/);
  assert.match(problemsOf('2026-11-05-x.md', entry({ detected: 'yesterday' })).join(), /"detected" must be/);
  assert.match(problemsOf('2026-11-05-x.md', null).join(), /no front matter/);
});

test('problemsOf: the file name date must be the start day, and times must be in order', () => {
  assert.match(problemsOf('2026-11-06-x.md', entry()).join(), /file name date/);
  assert.match(problemsOf('2026-11-05-x.md', entry({ detected: '2026-11-05T09:00Z' })).join(), /"detected" is before "started"/);
  assert.match(problemsOf('2026-11-05-x.md', entry({ resolved: '2026-11-05T10:10Z' })).join(), /"resolved" is before "detected"/);
});

test('problemsOf: a resolved entry needs some body, an open one may be bare', () => {
  assert.match(problemsOf('2026-11-05-x.md', entry({}, '')).join(), /needs a body/);
  assert.deepEqual(problemsOf('2026-11-05-x.md', entry({ resolved: null }, '')), []);
});

test('formatDuration picks a readable unit', () => {
  assert.equal(formatDuration(20 * 60000), '20 мин');
  assert.equal(formatDuration(3 * 3600000), '3.0 ч');
  assert.equal(formatDuration(72 * 3600000), '3.0 сут');
  assert.equal(formatDuration(null), '—');
});

test('summarize: counts, MTTR from the entries that have exact times, causes and detection', () => {
  const entries = [
    entry({ started: '2026-11-05T10:00Z', resolved: '2026-11-05T11:00Z', cause: 'deploy', 'detected-by': 'owner' }),
    entry({ started: '2026-11-10T10:00Z', detected: '2026-11-10T10:10Z', resolved: '2026-11-10T13:00Z', cause: 'deploy', 'detected-by': 'alert' }),
    entry({ started: '2026-11-15', detected: '2026-11-15', resolved: '2026-11-15', cause: 'network', 'detected-by': 'owner' }),
    entry({ started: '2026-10-02T10:00Z', resolved: '2026-10-02T11:00Z' }),
  ];
  const out = summarize(entries, '2026-11');
  assert.match(out, /Всего: \*\*3\*\* \(в предыдущем месяце, 2026-10: 1\)/);
  assert.match(out, /MTTR.*медиана 2\.0 ч.*по 2 из 3/);
  assert.match(out, /Время до обнаружения.*по 2 из 3/);
  assert.match(out, /- deploy: 2\n- network: 1/);
  assert.match(out, /2 из 3 заметили люди/);
});

test('summarize: no timed entries says so instead of inventing an MTTR', () => {
  const out = summarize([entry({ started: '2026-11-15', detected: '2026-11-15', resolved: '2026-11-15' })], '2026-11');
  assert.match(out, /MTTR\*\*: не посчитать/);
});

test('summarize: open incidents and open follow-ups are listed (follow-ups from the whole journal)', () => {
  const out = summarize(
    [entry({ resolved: null, title: 'Still broken' }), entry({ started: '2026-09-01', detected: '2026-09-01', resolved: '2026-09-01', title: 'Old' }, '## x\n- [ ] do the thing\n')],
    '2026-11',
  );
  assert.match(out, /Ещё не устранены:\*\*\n- Still broken/);
  assert.match(out, /Незакрытые последующие действия.*\n- do the thing — «Old»/);
});

test('summarize: an empty month says the silence may mean nothing was written', () => {
  const out = summarize([], '2026-11');
  assert.match(out, /Записей нет/);
  assert.match(out, /не записывались/);
});

test('summarize: January looks back to December of the previous year', () => {
  assert.match(summarize([entry({ started: '2025-12-30', detected: '2025-12-30', resolved: '2025-12-31' })], '2026-01'), /\(2025-12\): 1/);
});

function run(files, args) {
  const dir = mkdtempSync(join(tmpdir(), 'incidents-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return spawnSync(process.execPath, [SCRIPT, '--dir', dir, ...args], { encoding: 'utf8' });
}

test('cli --check: ok exits 0, problems exit 1 and name the file; README and TEMPLATE are not entries', () => {
  const ok = run({ '2026-11-05-a.md': doc(), 'README.md': 'x', 'TEMPLATE.md': 'x' }, ['--check']);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /1 incident entry ok/);
  const bad = run({ '2026-11-05-a.md': doc({ cause: 'nope' }) }, ['--check']);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /2026-11-05-a\.md: "cause" must be one of/);
});

test('cli --month: prints the summary and mentions how many entries it had to skip', () => {
  const r = run({ '2026-11-05-a.md': doc(), '2026-11-06-b.md': doc({ cause: 'nope', started: '2026-11-06T10:00Z', detected: '2026-11-06T10:30Z', resolved: '2026-11-06T12:00Z' }) }, ['--month', '2026-11']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Всего: \*\*1\*\*/);
  assert.match(r.stdout, /Пропущено записей с ошибками формата: 1/);
});

test('cli: usage errors', () => {
  assert.equal(run({}, []).status, 64);
  assert.equal(run({}, ['--month', 'nov']).status, 64);
  assert.equal(run({}, ['--bogus']).status, 64);
});

test('the real journal passes its own check and the template is itself a valid entry shape', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--dir', REAL_DIR, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout);
  assert.ok(CAUSES.includes('unknown'));
});
