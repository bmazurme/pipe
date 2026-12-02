#!/usr/bin/env node
// S2 — turns Trivy's JSON reports (one per image) into the body of one tracking issue: per image a count by kind of finding (OS packages / Node
// packages / compiled binaries such as xray and esbuild), then the findings worst-first, one line per package and version rather than per CVE.
// It prints nothing at all when there is nothing to report, which is what tells the workflow to close the issue.
//
//   node scripts/trivy-digest.mjs report.json [report.json ...]
//
// The last line of a non-empty body is `Digest: <hash>` over the findings' identity (image, package, installed version, CVE id): the workflow
// compares it with the issue's current body, so an unchanged night does not rewrite the issue or ping anyone.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RANK = { CRITICAL: 3, HIGH: 2, MEDIUM: 1, LOW: 0, UNKNOWN: 0 };
const MAX_ROWS = 30;

/** What a Trivy result is, in words that say what to do about it. */
export function kindOf(result) {
  if (result.Class === 'os-pkgs') return 'OS package';
  if (result.Type === 'gobinary') return `binary (${String(result.Target).split('/').pop()})`;
  return 'Node package';
}

/** Findings of one report, collapsed to one entry per (kind, package, installed version): the CVEs and the best fix known are merged. */
export function findingsOf(report) {
  const image = String(report?.ArtifactName ?? 'image').replace(/^[^/]+\//, '');
  const merged = new Map();
  for (const result of report?.Results ?? []) {
    const kind = kindOf(result);
    for (const v of result.Vulnerabilities ?? []) {
      const key = `${kind}|${v.PkgName}|${v.InstalledVersion}`;
      const entry = merged.get(key) ?? { image, kind, pkg: v.PkgName, installed: v.InstalledVersion, severity: 'UNKNOWN', ids: new Set(), fixes: new Set() };
      if ((RANK[v.Severity] ?? 0) > (RANK[entry.severity] ?? 0)) entry.severity = v.Severity;
      entry.ids.add(v.VulnerabilityID);
      for (const f of String(v.FixedVersion ?? '').split(',')) if (f.trim()) entry.fixes.add(f.trim());
      merged.set(key, entry);
    }
  }
  return [...merged.values()].map((e) => ({ ...e, ids: [...e.ids].sort(), fixes: [...e.fixes] }));
}

/** The oldest-fix-that-works guess: the first listed fixed version (Trivy lists the nearest branch first). */
const fixHint = (f) => (f.fixes.length ? f.fixes[0] : 'no fix listed');

export function digest(reports) {
  const all = reports.flatMap(findingsOf);
  if (!all.length) return '';
  const lines = ['Trivy found fixable HIGH/CRITICAL vulnerabilities in the published images (`:stable`, linux/amd64). One line per package and version.', ''];
  const images = [...new Set(all.map((f) => f.image))].sort();
  for (const image of images) {
    const mine = all.filter((f) => f.image === image);
    const byKind = {};
    for (const f of mine) byKind[f.kind] = (byKind[f.kind] ?? 0) + 1;
    lines.push(`**${image}** — ${mine.length} package(s): ${Object.entries(byKind).map(([k, n]) => `${n} ${k}`).join(', ')}`);
  }
  lines.push('', '| image | kind | package | installed | fix | severity | CVEs |', '|---|---|---|---|---|---|---|');
  const worst = [...all].sort((a, b) => (RANK[b.severity] ?? 0) - (RANK[a.severity] ?? 0) || a.image.localeCompare(b.image) || a.pkg.localeCompare(b.pkg));
  for (const f of worst.slice(0, MAX_ROWS)) {
    const ids = f.ids.length > 2 ? `${f.ids.slice(0, 2).join(', ')} +${f.ids.length - 2}` : f.ids.join(', ');
    lines.push(`| ${f.image} | ${f.kind} | ${f.pkg} | ${f.installed} | ${fixHint(f)} | ${f.severity} | ${ids} |`);
  }
  if (worst.length > MAX_ROWS) lines.push('', `…and ${worst.length - MAX_ROWS} more (worst-first above; the full list is in the workflow run's artifact).`);
  lines.push(
    '',
    'How these usually close: **OS package** rows are fixed by rebuilding the image on a current base (dispatch "Publish images" — nothing in the repository changes); every runtime stage also runs `apk upgrade --no-cache`, so a row that survives a rebuild means Alpine itself has no fixed package yet; **Node package** rows by a lockfile bump in the root it comes from; **binary** rows by bumping the pinned `xray` stage in both Dockerfiles (`scripts/xray-config-check.mjs` validates the new one), or by removing a dev tool from the image. To accept a finding for a while, add its CVE id to `.trivyignore` with an expiry (`CVE-… exp:2027-03-01`) and a comment saying why.',
  );
  const identity = all.flatMap((f) => f.ids.map((id) => `${f.image}|${f.pkg}|${f.installed}|${id}`)).sort();
  lines.push('', `Digest: ${createHash('sha256').update(identity.join('\n')).digest('hex').slice(0, 16)}`);
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('usage: trivy-digest.mjs report.json [report.json ...]');
    process.exitCode = 64;
  } else {
    const out = digest(files.map((f) => JSON.parse(readFileSync(f, 'utf8'))));
    if (out) console.log(out);
  }
}
