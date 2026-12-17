import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { generateKeys, idOf, keyIdOf } from './release-keys.mjs';

const script = fileURLToPath(new URL('./release-keys.mjs', import.meta.url));

test('generate gives a readable Ed25519 pair whose key id matches the public key', () => {
  const keys = generateKeys();
  const privateKey = createPrivateKey({ key: Buffer.from(keys.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  const publicDer = Buffer.from(keys.publicKey, 'base64');

  assert.equal(privateKey.asymmetricKeyType, 'ed25519');
  assert.equal(createPublicKey({ key: publicDer, format: 'der', type: 'spki' }).asymmetricKeyType, 'ed25519');
  assert.equal(keys.keyId, keyIdOf(publicDer));
  assert.equal(idOf(keys.publicKey), keys.keyId);
  assert.match(keys.keyId, /^[0-9a-f]{8}$/);
});

test('two generated keys are different', () => {
  assert.notEqual(generateKeys().publicKey, generateKeys().publicKey);
});

test('the CLI prints both keys, and `id` agrees with `generate`', () => {
  const out = execFileSync(process.execPath, [script, 'generate'], { encoding: 'utf-8' });
  const keyId = /key id:\s+([0-9a-f]{8})/.exec(out)?.[1];
  const publicKey = /^'(.+)',$/m.exec(out)?.[1];

  assert.ok(keyId && publicKey);
  assert.equal(execFileSync(process.execPath, [script, 'id', publicKey], { encoding: 'utf-8' }).trim(), keyId);
});

test('`id` refuses what is not a public key, and a bare call prints usage', () => {
  assert.equal(spawnSync(process.execPath, [script, 'id', 'garbage']).status, 1);
  assert.equal(spawnSync(process.execPath, [script]).status, 2);
});
