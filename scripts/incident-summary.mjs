#!/usr/bin/env node
// R11 — the incident journal's tooling. Entries are docs/incidents/YYYY-MM-DD-<slug>.md with a flat front matter (see docs/incidents/README.md);
// this script checks them and turns a month of them into the summary «сколько, как быстро чинили, что ломается чаще всего».
//
//   node scripts/incident-summary.mjs --check [--dir docs/incidents]          validate every entry; exit 1 listing the problems
//   node scripts/incident-summary.mjs --month 2026-11 [--dir docs/incidents]  the month's summary, markdown, on stdout
//
// A time is `YYYY-MM-DD` (the day is known, the hour is not) or `YYYY-MM-DDTHH:MMZ` (UTC). Durations are computed only from entries that
// have the full time on both ends, and the summary says out of how many entries — an MTTR over guessed hours would be worse than none.

import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CAUSES = ['config', 'deploy', 'capacity', 'dependency', 'network', 'hardware', 'security', 'human', 'bug', 'unknown'];
export const DETECTED_BY = ['alert', 'probe', 'owner', 'user', 'audit'];
export const IMPACTS = ['none', 'degraded', 'down'];

const TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}Z)?$/;
const FILE = /^(\d{4}-\d{2}-\d{2})-[a-z0-9][a-z0-9-]*\.md$/;

/** Splits an entry into its flat front matter and body; returns null when there is no front matter block. */
export function parseEntry(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  const body = m[2];
  const followups = [...body.matchAll(/^\s*- \[( |x|X)\] (.+)$/gm)].map((f) => ({ done: f[1] !== ' ', text: f[2].trim() }));
  return { meta, body, followups };
}

/** Milliseconds for a full timestamp, the day's UTC midnight for a date, NaN for anything else. */
const stamp = (t) => (TIME.test(t ?? '') ? Date.parse(t.length === 10 ? `${t}T00:00:00Z` : t.replace('Z', ':00Z')) : NaN);
const hasTime = (t) => (t ?? '').length > 10;

/** The problems of one entry (empty when it is fine). `file` is the base file name. */
export function problemsOf(file, entry) {
  const out = [];
  const fm = FILE.exec(file);
  if (!fm) out.push('file name must be YYYY-MM-DD-slug.md (lowercase letters, digits, dashes)');
  if (!entry) return [...out, 'no front matter block (--- … ---) at the top'];
  const { meta } = entry;
  for (const key of ['title', 'started', 'detected', 'cause', 'detected-by', 'impact']) if (!meta[key]) out.push(`"${key}" is missing`);
  for (const key of ['started', 'detected', 'resolved']) {
    if (meta[key] && !TIME.test(meta[key])) out.push(`"${key}" must be YYYY-MM-DD or YYYY-MM-DDTHH:MMZ (UTC)`);
  }
  if (meta.cause && !CAUSES.includes(meta.cause)) out.push(`"cause" must be one of ${CAUSES.join(', ')}`);
  if (meta['detected-by'] && !DETECTED_BY.includes(meta['detected-by'])) out.push(`"detected-by" must be one of ${DETECTED_BY.join(', ')}`);
  if (meta.impact && !IMPACTS.includes(meta.impact)) out.push(`"impact" must be one of ${IMPACTS.join(', ')}`);
  if (fm && meta.started && TIME.test(meta.started) && meta.started.slice(0, 10) !== fm[1]) out.push('the file name date must be the day the incident started');
  const [s, d, r] = [stamp(meta.started), stamp(meta.detected), stamp(meta.resolved)];
  if (!Number.isNaN(s) && !Number.isNaN(d) && d < s) out.push('"detected" is before "started"');
  if (!Number.isNaN(d) && !Number.isNaN(r) && r < d) out.push('"resolved" is before "detected"');
  if (meta.resolved && entry.followups.length === 0 && !/^##\s+/m.test(entry.body)) out.push('a resolved incident needs a body: what broke, how it was found, what changed');
  return out;
}

/** Reads every entry of a directory (README/TEMPLATE excluded). */
export function loadEntries(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md') && !['README.md', 'TEMPLATE.md'].includes(f))
    .sort()
    .map((file) => ({ file, entry: parseEntry(readFileSync(join(dir, file), 'utf8')) }));
}

const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null;
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function formatDuration(ms) {
  if (ms === null || ms === undefined) return '—';
  const min = Math.round(ms / 60000);
  if (min < 90) return `${min} мин`;
  const h = min / 60;
  return h < 48 ? `${h.toFixed(1)} ч` : `${(h / 24).toFixed(1)} сут`;
}

const tally = (items) => {
  const c = {};
  for (const i of items) c[i] = (c[i] ?? 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

const previousMonth = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
};

/** The month's summary. `entries` are parsed and valid ones only; the month is by the day the incident started. */
export function summarize(entries, month) {
  const of = (m) => entries.filter((e) => e.meta.started.startsWith(m));
  const mine = of(month);
  const prev = of(previousMonth(month));
  const lines = [`## Инциденты за ${month}`, ''];
  if (!mine.length) {
    lines.push(
      'Записей нет. Либо спокойный месяц, либо разборы не записывались: если на этот месяц приходился ручной ремонт, заведите запись задним числом (`docs/incidents/TEMPLATE.md`).',
      '',
      `Предыдущий месяц (${previousMonth(month)}): ${prev.length}.`,
    );
    return lines.join('\n');
  }
  lines.push(`Всего: **${mine.length}** (в предыдущем месяце, ${previousMonth(month)}: ${prev.length}).`, '');

  const timed = mine.filter((e) => hasTime(e.meta.started) && hasTime(e.meta.resolved));
  const repair = timed.map((e) => stamp(e.meta.resolved) - stamp(e.meta.started));
  const detect = mine.filter((e) => hasTime(e.meta.started) && hasTime(e.meta.detected)).map((e) => stamp(e.meta.detected) - stamp(e.meta.started));
  lines.push(
    repair.length
      ? `- **MTTR** (от начала до устранения): медиана ${formatDuration(median(repair))}, среднее ${formatDuration(mean(repair))} — по ${repair.length} из ${mine.length} записей (остальные без точного времени).`
      : `- **MTTR**: не посчитать — ни у одной из ${mine.length} записей нет точного времени начала и устранения (пишите \`YYYY-MM-DDTHH:MMZ\`).`,
    detect.length
      ? `- **Время до обнаружения**: медиана ${formatDuration(median(detect))} — по ${detect.length} из ${mine.length}.`
      : `- **Время до обнаружения**: не посчитать — нет записей с точным временем начала и обнаружения.`,
  );
  const longest = timed.map((e, i) => ({ e, ms: repair[i] })).sort((a, b) => b.ms - a.ms)[0];
  if (longest) lines.push(`- Самый долгий: «${longest.e.meta.title}» — ${formatDuration(longest.ms)}.`);
  lines.push('');

  lines.push('**Причины** (чаще всего — сверху):', ...tally(mine.map((e) => e.meta.cause)).map(([k, n]) => `- ${k}: ${n}`), '');
  lines.push('**Как обнаружили:**', ...tally(mine.map((e) => e.meta['detected-by'])).map(([k, n]) => `- ${k}: ${n}`), '');
  const byOwner = mine.filter((e) => ['owner', 'user'].includes(e.meta['detected-by'])).length;
  if (byOwner) lines.push(`${byOwner} из ${mine.length} заметили люди, а не мониторинг — каждый такой случай — кандидат на новую пробу или тревогу.`, '');
  lines.push('**Влияние:**', ...tally(mine.map((e) => e.meta.impact)).map(([k, n]) => `- ${k}: ${n}`), '');

  const open = mine.filter((e) => !e.meta.resolved);
  if (open.length) lines.push('**Ещё не устранены:**', ...open.map((e) => `- ${e.meta.title} (с ${e.meta.started})`), '');
  const todo = entries.flatMap((e) => e.followups.filter((f) => !f.done).map((f) => ({ title: e.meta.title, text: f.text })));
  if (todo.length) lines.push(`**Незакрытые последующие действия** (по всему журналу, ${todo.length}):`, ...todo.map((t) => `- ${t.text} — «${t.title}»`), '');
  lines.push('**Записи месяца:**', ...mine.map((e) => `- ${e.meta.started.slice(0, 10)} — ${e.meta.title} (${e.meta.cause}, ${e.meta.impact})`));
  return lines.join('\n');
}

function main(argv) {
  let dir = resolve(fileURLToPath(import.meta.url), '..', '..', 'docs', 'incidents');
  let month = '';
  let check = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir') dir = resolve(argv[(i += 1)]);
    else if (argv[i] === '--month') month = argv[(i += 1)];
    else if (argv[i] === '--check') check = true;
    else {
      console.error(`unknown argument ${argv[i]}`);
      return 64;
    }
  }
  const loaded = loadEntries(dir);
  const bad = loaded.map(({ file, entry }) => ({ file, problems: problemsOf(basename(file), entry) })).filter((x) => x.problems.length);
  if (check) {
    for (const b of bad) for (const p of b.problems) console.log(`${b.file}: ${p}`);
    if (!bad.length) console.log(`${loaded.length} incident entr${loaded.length === 1 ? 'y' : 'ies'} ok`);
    return bad.length ? 1 : 0;
  }
  if (!/^\d{4}-\d{2}$/.test(month)) {
    console.error('usage: incident-summary.mjs --check | --month YYYY-MM [--dir path]');
    return 64;
  }
  const badFiles = new Set(bad.map((b) => b.file));
  const valid = loaded.filter((l) => !badFiles.has(l.file)).map((l) => l.entry);
  console.log(summarize(valid, month));
  if (bad.length) console.log(`\n_Пропущено записей с ошибками формата: ${bad.length} (\`--check\` покажет какие)._`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
