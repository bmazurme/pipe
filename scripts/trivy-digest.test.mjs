import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { digest, findingsOf, kindOf } from './trivy-digest.mjs';

const SCRIPT = resolve(fileURLToPath(import.meta.url), '..', 'trivy-digest.mjs');

const vuln = (id, pkg, installed, severity, fixed = '1.0.1') => ({ VulnerabilityID: id, PkgName: pkg, InstalledVersion: installed, Severity: severity, FixedVersion: fixed });
const report = (name, ...results) => ({ ArtifactName: `ghcr.io/o/${name}:stable`, Results: results });
const os = (...v) => ({ Class: 'os-pkgs', Type: 'alpine', Target: 'img (alpine 3.24)', Vulnerabilities: v });
const node = (...v) => ({ Class: 'lang-pkgs', Type: 'node-pkg', Target: 'Node.js', Vulnerabilities: v });
const go = (target, ...v) => ({ Class: 'lang-pkgs', Type: 'gobinary', Target: target, Vulnerabilities: v });

test('kindOf says what to do about a result', () => {
  assert.equal(kindOf(os()), 'OS package');
  assert.equal(kindOf(node()), 'Node package');
  assert.equal(kindOf(go('usr/local/bin/xray')), 'binary (xray)');
});

test('findingsOf merges the CVEs of one package and version, keeps the worst severity and the listed fixes', () => {
  const f = findingsOf(report('worker', os(vuln('CVE-1', 'git', '2.54', 'HIGH', '2.54.1'), vuln('CVE-2', 'git', '2.54', 'CRITICAL', '2.54.1, 2.55'), vuln('CVE-3', 'zlib', '1.3', 'HIGH'))));
  assert.equal(f.length, 2);
  const git = f.find((x) => x.pkg === 'git');
  assert.deepEqual(git.ids, ['CVE-1', 'CVE-2']);
  assert.equal(git.severity, 'CRITICAL');
  assert.deepEqual(git.fixes, ['2.54.1', '2.55']);
  assert.equal(git.image, 'o/worker:stable');
});

test('the same package at two versions is two findings', () => {
  assert.equal(findingsOf(report('w', node(vuln('CVE-1', 'undici', '6.28', 'HIGH'), vuln('CVE-1', 'undici', '7.30', 'HIGH')))).length, 2);
});

test('nothing to report is an empty string (the workflow closes the issue on it)', () => {
  assert.equal(digest([]), '');
  assert.equal(digest([report('w', os(), node())]), '');
  assert.equal(digest([{ ArtifactName: 'x' }]), '');
});

test('the body counts per image and kind, lists worst-first and ends with a digest line', () => {
  const body = digest([
    report('worker', os(vuln('CVE-1', 'git', '2.54', 'HIGH')), node(vuln('CVE-9', 'undici', '7.30', 'HIGH'))),
    report('backend', go('usr/local/bin/xray', vuln('CVE-5', 'stdlib', 'v1.23', 'CRITICAL'))),
  ]);
  assert.match(body, /\*\*o\/backend:stable\*\* — 1 package\(s\): 1 binary \(xray\)/);
  assert.match(body, /\*\*o\/worker:stable\*\* — 2 package\(s\): 1 OS package, 1 Node package/);
  const rows = body.split('\n').filter((l) => l.startsWith('| o/'));
  assert.match(rows[0], /stdlib/); // the CRITICAL one first
  assert.match(body, /\nDigest: [0-9a-f]{16}$/);
});

test('long lists are capped, with a count of the rest', () => {
  const many = Array.from({ length: 45 }, (_, i) => vuln(`CVE-${i}`, `pkg${i}`, '1.0', 'HIGH'));
  const body = digest([report('w', node(...many))]);
  assert.equal(body.split('\n').filter((l) => l.startsWith('| o/')).length, 30);
  assert.match(body, /and 15 more/);
});

test('several CVEs of one package are abbreviated in the row', () => {
  const body = digest([report('w', node(vuln('CVE-1', 'm', '1', 'HIGH'), vuln('CVE-2', 'm', '1', 'HIGH'), vuln('CVE-3', 'm', '1', 'HIGH')))]);
  assert.match(body, /CVE-1, CVE-2 \+1/);
});

test('the digest changes when a finding appears and not when only the order or the fix text changes', () => {
  const a = digest([report('w', node(vuln('CVE-1', 'a', '1', 'HIGH'), vuln('CVE-2', 'b', '1', 'HIGH')))]);
  const reordered = digest([report('w', node(vuln('CVE-2', 'b', '1', 'HIGH'), vuln('CVE-1', 'a', '1', 'HIGH', '9.9')))]);
  const more = digest([report('w', node(vuln('CVE-1', 'a', '1', 'HIGH'), vuln('CVE-2', 'b', '1', 'HIGH'), vuln('CVE-3', 'c', '1', 'HIGH')))]);
  const last = (s) => s.split('\n').pop();
  assert.equal(last(a), last(reordered));
  assert.notEqual(last(a), last(more));
});

test('a vulnerability without a fix is labelled as such', () => {
  assert.match(digest([report('w', node(vuln('CVE-1', 'a', '1', 'HIGH', '')))]), /no fix listed/);
});

test('cli: prints the body for a report file, nothing for a clean one, and usage for no arguments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trivy-digest-'));
  const dirty = join(dir, 'dirty.json');
  const clean = join(dir, 'clean.json');
  writeFileSync(dirty, JSON.stringify(report('w', node(vuln('CVE-1', 'a', '1', 'HIGH')))));
  writeFileSync(clean, JSON.stringify(report('w', node())));
  assert.match(spawnSync(process.execPath, [SCRIPT, dirty], { encoding: 'utf8' }).stdout, /Digest: /);
  assert.equal(spawnSync(process.execPath, [SCRIPT, clean], { encoding: 'utf8' }).stdout, '');
  assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status, 64);
});
