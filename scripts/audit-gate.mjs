#!/usr/bin/env node
// S2 — the nightly dependency gate: `npm audit --omit=dev` over every npm root, failing on any advisory of `high` or worse that is not
// listed in scripts/audit-exceptions.json. An exception is an advisory id + root + reason + an expiry date: an expired one stops
// excusing the advisory (the gate goes red again), and one whose advisory is no longer reported is called out as unused so the list
// cannot silently grow stale. This is how "high = 0" stays true while a known, planned upgrade (S4) is still pending.
//
//   node scripts/audit-gate.mjs [--min high|critical] [--exceptions path] [root-dir ...]    (default roots: . bridge reports)
//
// Output, one line per finding (the workflow parses it):
//   FAIL <root> <id> <package> <severity> <title>
//   EXCEPTED <root> <id> <package> until <date> — <reason>
//   EXPIRED <root> <id> <package> since <date> — <reason>       (also printed as FAIL)
//   UNUSED <root> <id> — <reason>                               (informational)
//   UNSURE <root> <why>                                          (npm audit could not run / answer)
// Exit: 0 nothing to fix · 1 at least one FAIL · 2 could not tell (and nothing failed).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

/** The advisory objects of an `npm audit --json` report (`via` entries that are objects; string entries are just the chain). */
export function advisoriesOf(report) {
  const found = new Map();
  for (const vuln of Object.values(report?.vulnerabilities ?? {})) {
    for (const via of vuln.via ?? []) {
      if (typeof via !== 'object' || via === null) continue;
      const ghsa = /GHSA-[a-z0-9-]+/i.exec(String(via.url ?? ''))?.[0];
      const id = ghsa ?? `npm:${via.source}`;
      if (!found.has(id)) found.set(id, { id, name: String(via.name ?? ''), severity: String(via.severity ?? 'info'), title: String(via.title ?? '') });
    }
  }
  return [...found.values()];
}

/**
 * Splits a root's advisories into what fails, what is excused and what is unused.
 * `today` is a YYYY-MM-DD string; an exception is valid through its `until` day inclusive.
 */
export function judge({ root, advisories, exceptions, min = 'high', today }) {
  const forRoot = exceptions.filter((e) => e.root === root);
  const failing = [];
  const excepted = [];
  const expired = [];
  const used = new Set();
  for (const a of advisories) {
    if ((RANK[a.severity] ?? 0) < RANK[min]) continue;
    const ex = forRoot.find((e) => e.id.toLowerCase() === a.id.toLowerCase());
    if (!ex) {
      failing.push(a);
      continue;
    }
    used.add(ex);
    if (ex.until >= today) excepted.push({ ...a, until: ex.until, reason: ex.reason });
    else {
      expired.push({ ...a, until: ex.until, reason: ex.reason });
      failing.push(a);
    }
  }
  const unused = forRoot.filter((e) => !used.has(e));
  return { failing, excepted, expired, unused };
}

/** Checks the shape of the exceptions file; returns the problems (empty when fine). */
export function exceptionProblems(list) {
  if (!Array.isArray(list)) return ['the exceptions file must be a JSON array'];
  const problems = [];
  list.forEach((e, i) => {
    for (const key of ['id', 'root', 'until', 'reason']) {
      if (typeof e?.[key] !== 'string' || !e[key].trim()) problems.push(`entry ${i}: "${key}" is required`);
    }
    if (typeof e?.until === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(e.until)) problems.push(`entry ${i}: "until" must be YYYY-MM-DD`);
  });
  return problems;
}

function runAudit(dir) {
  try {
    return { report: JSON.parse(execFileSync('npm', ['audit', '--omit=dev', '--json'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) };
  } catch (err) {
    // npm audit exits non-zero when it finds something but still prints the report; no report at all means it could not answer.
    try {
      return { report: JSON.parse(String(err.stdout ?? '')) };
    } catch {
      return { error: String(err.stderr || err.message || 'npm audit failed').split('\n')[0] };
    }
  }
}

function main(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  let min = 'high';
  let exceptionsPath = resolve(here, 'audit-exceptions.json');
  const roots = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--min') min = argv[(i += 1)];
    else if (argv[i] === '--exceptions') exceptionsPath = resolve(argv[(i += 1)]);
    else roots.push(argv[i]);
  }
  if (!(min in RANK) || min === 'info') {
    console.error(`--min must be one of low, moderate, high, critical (got ${min})`);
    return 64;
  }
  const exceptions = JSON.parse(readFileSync(exceptionsPath, 'utf8'));
  const problems = exceptionProblems(exceptions);
  if (problems.length) {
    for (const p of problems) console.log(`UNSURE exceptions ${p}`);
    return 2;
  }
  const today = process.env.AUDIT_GATE_TODAY || new Date().toISOString().slice(0, 10);
  let failed = false;
  let unsure = false;
  for (const root of roots.length ? roots : ['.', 'bridge', 'reports']) {
    const { report, error } = runAudit(root);
    if (!report) {
      console.log(`UNSURE ${root} ${error}`);
      unsure = true;
      continue;
    }
    const verdict = judge({ root, advisories: advisoriesOf(report), exceptions, min, today });
    for (const a of verdict.failing) console.log(`FAIL ${root} ${a.id} ${a.name} ${a.severity} ${a.title}`);
    for (const a of verdict.expired) console.log(`EXPIRED ${root} ${a.id} ${a.name} since ${a.until} — ${a.reason}`);
    for (const a of verdict.excepted) console.log(`EXCEPTED ${root} ${a.id} ${a.name} until ${a.until} — ${a.reason}`);
    for (const e of verdict.unused) console.log(`UNUSED ${root} ${e.id} — ${e.reason}`);
    if (verdict.failing.length) failed = true;
  }
  return failed ? 1 : unsure ? 2 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
