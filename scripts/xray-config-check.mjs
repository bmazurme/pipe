#!/usr/bin/env node
// S9 — the Xray binary is pinned (tag + digest) in worker/Dockerfile and bridge/apps/backend/Dockerfile. This script is what makes bumping it safe:
//   1. both Dockerfiles must carry the SAME pin (a stage `FROM ghcr.io/xtls/xray-core:<tag>@sha256:<digest> AS xray`, used by `COPY --from=xray`);
//   2. the configs that bridge's and the worker's builders emit (a single link, a pool, a pool with a standby) are run through `xray run -test` of
//      exactly that image. A new Xray that rejects a field we send fails here, in a pull request, instead of on the board that carries the VPN traffic.
//
//   node scripts/xray-config-check.mjs [--pin-only]
// Exit: 0 fine · 1 a pin mismatch or a rejected config · 2 docker is not available (nothing was checked beyond the pin).
// Node >= 22.18 (the builders are imported as TypeScript source; they have no imports of their own).

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const DOCKERFILES = ['bridge/apps/backend/Dockerfile', 'worker/Dockerfile'];

const PIN = /^FROM\s+(ghcr\.io\/xtls\/xray-core:[0-9][0-9A-Za-z._-]*@sha256:[0-9a-f]{64})\s+AS\s+xray\s*$/m;

/** The pinned image reference of a Dockerfile's text, or null when there is no (complete) pin or the stage is not used. */
export function pinOf(text) {
  const ref = PIN.exec(text)?.[1] ?? null;
  return ref && /^COPY\s+--from=xray\s/m.test(text) ? ref : null;
}

/** What is wrong with the pins of these Dockerfiles ({ name: text }); empty when there is one pin and every file carries it. */
export function pinProblems(files) {
  const pins = Object.entries(files).map(([name, text]) => [name, pinOf(text)]);
  const problems = pins.filter(([, p]) => !p).map(([n]) => `${n}: no pinned xray stage (FROM ghcr.io/xtls/xray-core:<tag>@sha256:<digest> AS xray) used by COPY --from=xray`);
  const distinct = new Set(pins.map(([, p]) => p).filter(Boolean));
  if (distinct.size > 1) problems.push(`the Dockerfiles pin different xray images: ${pins.map(([n, p]) => `${n}=${p}`).join(', ')}`);
  return problems;
}

// a Reality public key is a 32-byte x25519 value, base64url — Xray validates the shape, so the placeholder must be one
const PBK = Buffer.alloc(32, 7).toString('base64url');
const LINK = (host, id) =>
  `vless://${id}@${host}:443?security=reality&encryption=none&pbk=${PBK}&fp=chrome&sni=www.samsung.com&sid=ab12&type=tcp&flow=xtls-rprx-vision#n`;

/** The configs to validate, from both builders: [label, config object]. */
export async function sampleConfigs() {
  const out = [];
  for (const [label, file] of [
    ['bridge', 'bridge/apps/backend/src/tunnel/xray-config.ts'],
    ['worker', 'worker/src/vpn/vless.ts'],
  ]) {
    const { parseVless, buildXrayConfig } = await import(pathToFileURL(join(ROOT, file)).href);
    const a = parseVless(LINK('a.example', '11111111-2222-3333-4444-555555555555'));
    const b = parseVless(LINK('b.example', '66666666-7777-8888-9999-000000000000'));
    const c = parseVless(LINK('c.example', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'));
    out.push([`${label}: one link`, buildXrayConfig(a, 18081)]);
    out.push([`${label}: a pool of two`, buildXrayConfig([a, b], 18081)]);
    out.push([`${label}: a pool with a standby`, buildXrayConfig([a, b], 18081, 'firefox', [c])]);
  }
  return out;
}

function main(argv) {
  const files = Object.fromEntries(DOCKERFILES.map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]));
  const problems = pinProblems(files);
  for (const p of problems) console.log(`FAIL ${p}`);
  if (problems.length) return 1;
  const image = pinOf(files[DOCKERFILES[0]]);
  console.log(`pin ok: ${image}`);
  if (argv.includes('--pin-only')) return 0;

  if (spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }).status !== 0) {
    console.log('UNSURE docker is not available: the configs were not validated');
    return 2;
  }
  return sampleConfigs().then((configs) => {
    const dir = mkdtempSync(join(tmpdir(), 'xray-check-'));
    // the Xray image runs as an unprivileged user: a 0700 temp directory owned by this one would be unreadable inside the container (a CI runner has no Docker Desktop to hide that)
    chmodSync(dir, 0o755);
    let failed = false;
    configs.forEach(([label, config], i) => {
      const name = `c${i}.json`;
      writeFileSync(join(dir, name), JSON.stringify(config), { mode: 0o644 });
      // --platform: whatever this machine runs; the config schema does not differ between architectures
      const r = spawnSync('docker', ['run', '--rm', '-v', `${dir}:/cfg:ro`, image, 'run', '-test', '-c', `/cfg/${name}`], { encoding: 'utf8' });
      const ok = r.status === 0 && /Configuration OK/i.test(`${r.stdout}${r.stderr}`);
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
      if (!ok) {
        failed = true;
        console.log(String(`${r.stdout}${r.stderr}`).trim().split('\n').slice(-5).map((l) => `     ${l}`).join('\n'));
      }
    });
    return failed ? 1 : 0;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  Promise.resolve(main(process.argv.slice(2))).then((code) => {
    process.exitCode = code;
  });
}
