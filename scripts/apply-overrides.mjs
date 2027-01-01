#!/usr/bin/env node
// Makes an npm root's package-lock.json obey its own `overrides`.
//
// npm (10 and 11 alike) applies `overrides` only while it RESOLVES a package. A package already resolved — in package-lock.json or in
// an installed node_modules (its hidden node_modules/.package-lock.json) — is kept as it is even when its version breaks an override,
// and neither `npm install`, `npm install --package-lock-only` nor `npm update <name>` re-resolves it. So an override added to
// package.json usually changes nothing: #1617 and #1709 both shipped one that left the vulnerable version in the lockfile, and the
// unzipper override sat unapplied for weeks behind an audit exception that blamed npm. A fresh resolution (no lockfile, no node_modules)
// does apply them, which is what this script borrows.
//
//   node scripts/apply-overrides.mjs --check [root-dir ...]   list the lockfile entries an override rejects; exit 1 if any (no network)
//   node scripts/apply-overrides.mjs [root-dir ...]           fix them (default roots: . bridge reports)
//
// Fixing: the root's package.json files (the root, its workspaces and its file: targets, at the same relative places) are copied to a
// temporary directory and resolved there from scratch with `npm install --package-lock-only --ignore-scripts`; then ONLY the packages an
// override rejects are taken from that resolution — every copy of the package with its nested node_modules, plus whatever new dependency
// it needs — and whatever nothing depends on any more is dropped. Everything else in the lockfile stays exactly as it was (a whole
// regenerated lockfile would move hundreds of unrelated packages at once). Afterwards run `npm ci` in that root and its tests.
//
// Checked: overrides of the form "name": "<range>", "name@<range>": "<range>" and "parent": { "name": "<range>" } where the child is
// nested under the parent in the lockfile. A spec that is not a semver range ($ref, npm:, file:, a URL) is reported as not checked.
// Exit: 0 all good · 1 a violation (--check) or a fix that did not take · 2 could not run.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- a small semver: just what override specs and lockfile versions need ----------

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim());
  return m ? { nums: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] } : null;
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] < b.nums[i] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return +x < +y ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** "1", "1.2", "1.x", "1.2.*" → the lowest version and how many parts were given. */
function partial(s) {
  const m = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/.exec(s);
  if (!m) return null;
  const parts = [m[1], m[2], m[3]];
  let given = 0;
  for (const p of parts) {
    if (p === undefined || /[xX*]/.test(p)) break;
    given++;
  }
  const nums = parts.map((p, i) => (i < given ? +p : 0));
  return { v: { nums, pre: m[4] && given === 3 ? m[4].split('.') : [] }, given };
}

const bump = (v, at) => ({ nums: v.nums.map((n, i) => (i < at ? n : i === at ? n + 1 : 0)), pre: ['0'] });

/** A comparator set ("a b c", all must hold) as a list of [op, version]. */
function comparators(set) {
  const out = [];
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(set);
  if (hyphen) {
    const lo = partial(hyphen[1]);
    const hi = partial(hyphen[2]);
    if (!lo || !hi) return null;
    out.push(['>=', lo.v]);
    out.push(hi.given === 3 ? ['<=', hi.v] : ['<', bump(hi.v, hi.given - 1)]);
    return out;
  }
  for (const raw of set.split(/\s+/).filter(Boolean)) {
    const m = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(raw);
    const op = m[1] ?? '';
    const p = partial(m[2]);
    if (!p) return null;
    const { v, given } = p;
    if (given === 0) {
      if (op === '<' || op === '>') out.push(['<', { nums: [0, 0, 0], pre: ['0'] }]);
      continue; // "*", "x", ">=*": anything
    }
    if (op === '^') {
      const at = v.nums[0] > 0 || given === 1 ? 0 : v.nums[1] > 0 || given === 2 ? 1 : 2;
      out.push(['>=', v], ['<', bump(v, at)]);
    } else if (op === '~') out.push(['>=', v], ['<', bump(v, given === 1 ? 0 : 1)]);
    else if (op === '' || op === '=') {
      if (given === 3) out.push(['=', v]);
      else out.push(['>=', v], ['<', bump(v, given - 1)]);
    } else if (op === '>') out.push(given === 3 ? ['>', v] : ['>=', bump(v, given - 1)]);
    else if (op === '<=') out.push(given === 3 ? ['<=', v] : ['<', bump(v, given - 1)]);
    else out.push([op, v]);
  }
  return out;
}

/** Whether `range` is a semver range this script understands (and not npm:, file:, $ref, a URL, a tag). */
export function isRange(range) {
  const s = String(range).trim();
  if (s === '' || s === '*') return true;
  return s.split('||').every((set) => comparators(set.trim()) !== null);
}

/** semver.satisfies for plain ranges; a prerelease version only satisfies a set that names the same [major, minor, patch] with a prerelease. */
export function satisfies(version, range) {
  const v = parseVersion(version);
  if (!v) return false;
  return String(range)
    .split('||')
    .some((set) => {
      const cs = comparators(set.trim());
      if (!cs) return false;
      const ok = cs.every(([op, c]) => {
        const r = compare(v, c);
        return op === '=' ? r === 0 : op === '>=' ? r >= 0 : op === '>' ? r > 0 : op === '<=' ? r <= 0 : r < 0;
      });
      if (!ok || !v.pre.length) return ok;
      return cs.some(([, c]) => c.pre.length && c.pre[0] !== '0' && c.nums.every((n, i) => n === v.nums[i]));
    });
}

// ---------- overrides and the lockfile ----------

/** The last package name in a lockfile key: "node_modules/a/node_modules/@s/b" → "@s/b"; "" / a workspace dir → null. */
export function nameOf(key) {
  const i = key.lastIndexOf('node_modules/');
  return i < 0 ? null : key.slice(i + 'node_modules/'.length);
}

/** The key of the package a lockfile entry sits under ("node_modules/a/node_modules/b" → "node_modules/a"), or null at the top. */
function parentOf(key) {
  const i = key.lastIndexOf('/node_modules/');
  return i < 0 ? null : key.slice(0, i);
}

function splitSelector(key) {
  const at = key.indexOf('@', 1);
  return at < 0 ? { name: key, selector: null } : { name: key.slice(0, at), selector: key.slice(at + 1) };
}

/** package.json `overrides` as a flat list of rules: { name, selector, spec, parent? } (parent = the enclosing override's package). */
export function overrideRules(overrides, parent = null, out = []) {
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (key === '.') continue;
    const { name, selector } = splitSelector(key);
    if (typeof value === 'string') out.push({ name, selector, spec: value, parent });
    else if (value && typeof value === 'object') {
      if (typeof value['.'] === 'string') out.push({ name, selector, spec: value['.'], parent });
      overrideRules(value, name, out);
    }
  }
  return out;
}

/**
 * The lockfile entries an override rejects: [{ key, name, version, spec, rule }], plus the rules that could not be checked.
 * A flat rule applies to every copy of the package; a `parent` rule only to copies nested directly under that parent.
 */
export function violations(lock, rules) {
  const found = [];
  const unchecked = [];
  for (const rule of rules) {
    if (!isRange(rule.spec) || (rule.selector !== null && !isRange(rule.selector))) {
      unchecked.push(rule);
      continue;
    }
    for (const [key, entry] of Object.entries(lock.packages ?? {})) {
      if (nameOf(key) !== rule.name || entry.link || !entry.version) continue;
      if (rule.parent !== null) {
        const p = parentOf(key);
        if (p === null || nameOf(p) !== rule.parent) continue;
      }
      if (rule.selector !== null && !satisfies(entry.version, rule.selector)) continue;
      if (!satisfies(entry.version, rule.spec)) found.push({ key, name: rule.name, version: entry.version, spec: rule.spec, rule });
    }
  }
  return { found, unchecked };
}

/** Node's lookup of `dep` from the package at `key`, over lockfile keys: nested node_modules first, then each ancestor, then the root. */
function lookupKeys(key, dep) {
  const keys = [];
  let at = key;
  while (at !== null) {
    keys.push(at === '' ? `node_modules/${dep}` : `${at}/node_modules/${dep}`);
    if (at === '') break;
    const p = parentOf(at);
    at = p ?? '';
  }
  return keys;
}

/** Where `dep` required from `key` resolves in `packages` (following links), or null. */
export function resolveDep(packages, key, dep) {
  for (const k of lookupKeys(key, dep)) {
    const e = packages[k];
    if (!e) continue;
    return e.link ? (packages[e.resolved] ? e.resolved : null) : k;
  }
  return null;
}

function depsOf(entry, withDev) {
  return {
    ...(entry.peerDependencies ?? {}),
    ...(entry.optionalDependencies ?? {}),
    ...(entry.dependencies ?? {}),
    ...(withDev ? (entry.devDependencies ?? {}) : {}),
  };
}

/** Every lockfile key reachable from the root, its workspaces and its file: targets (entries that do not live under node_modules). */
export function reachable(packages) {
  const seen = new Set();
  const queue = Object.keys(packages).filter((k) => !k.startsWith('node_modules/') && !k.includes('/node_modules/'));
  for (const k of queue) seen.add(k);
  // the links to the root's own workspaces / file: targets (node_modules/<name> → apps/x) are what npm creates for them
  for (const [k, e] of Object.entries(packages)) if (e.link && seen.has(e.resolved)) seen.add(k);
  while (queue.length) {
    const key = queue.shift();
    const top = !key.startsWith('node_modules/') && !key.includes('/node_modules/');
    for (const dep of Object.keys(depsOf(packages[key], top))) {
      // the link entry itself counts as used too
      for (const k of lookupKeys(key, dep)) {
        if (packages[k]) {
          if (packages[k].link) seen.add(k);
          break;
        }
      }
      const to = resolveDep(packages, key, dep);
      if (to !== null && !seen.has(to)) {
        seen.add(to);
        queue.push(to);
      }
    }
  }
  return seen;
}

// a few stale entries (left by a hand edit) are dropped with the rest; many mean this script misreads the lockfile
const MAX_ORPHANS = 10;

const subtree = (packages, key) => Object.keys(packages).filter((k) => k === key || k.startsWith(`${key}/node_modules/`));

/**
 * Takes the packages named in `names` from `fresh` (a from-scratch resolution of the same package.json files) into `current`:
 * every copy of them leaves, every copy in `fresh` comes in with its nested node_modules, a dependency they need that `current` cannot
 * give them at a satisfying version is brought along (hoisted where `fresh` has it when that place is free, nested under the package
 * otherwise), and entries nothing reaches any more are dropped. Returns the new `packages` object; throws when it cannot place something.
 */
export function transplant(current, fresh, names) {
  const before = reachable(current);
  const orphans = Object.keys(current).filter((k) => !before.has(k));
  if (orphans.length > MAX_ORPHANS) {
    throw new Error(`${orphans.length} lockfile entries look unused to this script (${orphans.slice(0, 3).join(', ')}…): its resolution disagrees with npm's, refusing to prune`);
  }
  const out = { ...current };
  for (const name of names) for (const k of Object.keys(out)) if (nameOf(k) === name && !out[k].link) for (const s of subtree(out, k)) delete out[s];
  const brought = [];
  for (const name of names) {
    for (const k of Object.keys(fresh)) {
      if (nameOf(k) !== name || fresh[k].link) continue;
      const p = parentOf(k);
      if (p !== null && !out[p]) continue; // nested under a package this lockfile does not hold at that place
      for (const s of subtree(fresh, k)) out[s] = fresh[s];
      brought.push(k);
    }
  }
  // dependencies of what came in
  const queue = [...brought];
  while (queue.length) {
    const key = queue.shift();
    const fromFresh = fresh[key];
    for (const [dep, range] of Object.entries(depsOf(out[key], false))) {
      const optional = (out[key].peerDependenciesMeta?.[dep]?.optional ?? false) || dep in (out[key].optionalDependencies ?? {});
      const at = resolveDep(out, key, dep);
      if (at !== null && (!isRange(range) || satisfies(out[at].version ?? '0.0.0', range))) continue;
      const freshAt = fromFresh ? resolveDep(fresh, key, dep) : null;
      if (freshAt === null) {
        if (optional || dep in (out[key].peerDependencies ?? {})) continue;
        throw new Error(`${key} needs ${dep}@${range}, and neither the lockfile nor the fresh resolution has it`);
      }
      const place = out[freshAt] === undefined && (parentOf(freshAt) === null || out[parentOf(freshAt)]) ? freshAt : `${key}/node_modules/${dep}`;
      if (out[place] !== undefined) throw new Error(`cannot place ${dep}@${fresh[freshAt].version} for ${key}: ${place} is taken`);
      for (const s of subtree(fresh, freshAt)) out[place + s.slice(freshAt.length)] = fresh[s];
      queue.push(place);
    }
  }
  const after = reachable(out);
  for (const k of Object.keys(out)) if (!after.has(k)) delete out[k];
  return out;
}

// ---------- running it over a root ----------

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Resolves `rootDir`'s package.json files from scratch in a temporary directory and returns that lockfile's `packages`. */
function freshResolution(rootDir, lock, run) {
  const dirs = Object.keys(lock.packages).filter((k) => !k.startsWith('node_modules/') && !k.includes('/node_modules/'));
  const depth = Math.max(0, ...dirs.map((d) => d.split('/').filter((s) => s === '..').length));
  const tmp = mkdtempSync(join(tmpdir(), 'apply-overrides-'));
  try {
    const root = join(tmp, ...Array.from({ length: depth }, (_, i) => `r${i}`));
    for (const d of dirs) {
      const from = join(rootDir, d, 'package.json');
      if (!existsSync(from)) throw new Error(`${from} is in the lockfile but not on disk`);
      mkdirSync(join(root, d), { recursive: true });
      copyFileSync(from, join(root, d, 'package.json'));
    }
    if (existsSync(join(rootDir, '.npmrc'))) copyFileSync(join(rootDir, '.npmrc'), join(root, '.npmrc'));
    run('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], root);
    return readJson(join(root, 'package-lock.json')).packages;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function defaultRun(cmd, args, cwd) {
  execFileSync(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'] });
}

/** Checks (and unless `check`, fixes) one root. Returns { code, lines }. */
export function applyRoot(rootDir, { check = false, run = defaultRun, label = rootDir } = {}) {
  const lines = [];
  const lockPath = join(rootDir, 'package-lock.json');
  if (!existsSync(lockPath)) return { code: 2, lines: [`UNSURE ${label} no package-lock.json`] };
  const rules = overrideRules(readJson(join(rootDir, 'package.json')).overrides);
  const lock = readJson(lockPath);
  const { found, unchecked } = violations(lock, rules);
  for (const r of unchecked) lines.push(`UNCHECKED ${label} ${r.parent ? `${r.parent} > ` : ''}${r.name}${r.selector ? `@${r.selector}` : ''}: "${r.spec}" is not a plain semver range`);
  if (!found.length) {
    lines.push(`OK ${label} every lockfile entry obeys the ${rules.length} override(s)`);
    return { code: 0, lines };
  }
  for (const v of found) lines.push(`${check ? 'VIOLATES' : 'FIXING'} ${label} ${v.key} ${v.version} — the override wants ${v.spec}`);
  if (check) {
    lines.push(`→ run: node scripts/apply-overrides.mjs ${label}, then npm ci and the tests in ${label}`);
    return { code: 1, lines };
  }
  const fresh = freshResolution(rootDir, lock, run);
  const names = [...new Set(found.map((v) => v.name))];
  const packages = transplant(lock.packages, fresh, names);
  const next = { ...lock, packages };
  const left = violations(next, rules).found;
  if (left.length) {
    for (const v of left) lines.push(`FAIL ${label} ${v.key} is still ${v.version} after the fix (a fresh resolution does not obey ${v.spec} either)`);
    return { code: 1, lines };
  }
  const added = Object.keys(packages).filter((k) => !(k in lock.packages) || packages[k].version !== lock.packages[k].version);
  const removed = Object.keys(lock.packages).filter((k) => !(k in packages));
  for (const k of added) lines.push(`SET ${label} ${k} ${lock.packages[k]?.version ?? '(new)'} → ${packages[k].version}`);
  for (const k of removed) lines.push(`DROP ${label} ${k} ${lock.packages[k].version ?? ''}`.trimEnd());
  writeFileSync(lockPath, `${JSON.stringify(next, null, 2)}\n`);
  lines.push(`→ now: cd ${label} && npm ci, then its build and tests`);
  return { code: 0, lines };
}

function main(argv) {
  const check = argv.includes('--check');
  const roots = argv.filter((a) => !a.startsWith('--'));
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  let code = 0;
  for (const r of roots.length ? roots : ['.', 'bridge', 'reports']) {
    let result;
    try {
      result = applyRoot(resolve(repo, r), { check, label: r });
    } catch (err) {
      result = { code: 2, lines: [`UNSURE ${r} ${err.message}`] };
    }
    for (const l of result.lines) console.log(l);
    code = Math.max(code, result.code);
  }
  return code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
