import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pinOf, pinProblems } from './xray-config-check.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const DIGEST = 'a'.repeat(64);
const df = (ref, copy = 'COPY --from=xray /usr/local/bin/xray /usr/local/bin/xray') => `FROM ${ref} AS xray\n\nFROM node:26-alpine\n${copy}\n`;
const REF = `ghcr.io/xtls/xray-core:26.11.9@sha256:${DIGEST}`;

test('pinOf reads a tag-and-digest pin that the xray stage copies from', () => {
  assert.equal(pinOf(df(REF)), REF);
});

test('pinOf refuses a tag without a digest, another image, a short digest, and a stage that nothing copies from', () => {
  assert.equal(pinOf(df('ghcr.io/xtls/xray-core:26.11.9')), null);
  assert.equal(pinOf(df(`ghcr.io/other/xray:26.11.9@sha256:${DIGEST}`)), null);
  assert.equal(pinOf(df(`ghcr.io/xtls/xray-core:26.11.9@sha256:${'a'.repeat(10)}`)), null);
  assert.equal(pinOf(df(REF, 'COPY --from=ghcr.io/xtls/xray-core:26.11.9 /usr/local/bin/xray /usr/local/bin/xray')), null);
});

test('pinProblems: one shared pin is fine, a missing or a differing one is named', () => {
  assert.deepEqual(pinProblems({ a: df(REF), b: df(REF) }), []);
  assert.match(pinProblems({ a: df(REF), b: 'FROM node\n' })[0], /^b: no pinned xray stage/);
  const other = `ghcr.io/xtls/xray-core:26.10.31@sha256:${'b'.repeat(64)}`;
  assert.match(pinProblems({ a: df(REF), b: df(other) }).join(), /pin different xray images/);
});

test('the real Dockerfiles carry one and the same pin', () => {
  const files = Object.fromEntries(['bridge/apps/backend/Dockerfile', 'worker/Dockerfile'].map((f) => [f, readFileSync(resolve(ROOT, f), 'utf8')]));
  assert.deepEqual(pinProblems(files), []);
});
