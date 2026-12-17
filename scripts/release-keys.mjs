#!/usr/bin/env node
// Keys for signed reports releases (bridge signs, reports verifies). Prints, never stores:
//
//   node scripts/release-keys.mjs generate     a new Ed25519 pair
//   node scripts/release-keys.mjs id <public>  the key id a public key (base64 SPKI DER) goes by in a signature
//
// The PRIVATE key goes into bridge's REPORTS_RELEASE_SIGNING_KEYS (a secret: the production env, nowhere else; several keys separated by a
// comma — every one signs). The PUBLIC key goes into reports/packages/server/src/updates/trusted-keys.ts and ships with a release.
// Rotation: generate the new pair, put BOTH private keys on bridge and BOTH public keys in trusted-keys.ts, release, wait until every
// reports has taken it, then drop the old pair.
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const keyIdOf = (spkiDer) => createHash('sha256').update(spkiDer).digest('hex').slice(0, 8);

export function generateKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });

  return {
    keyId: keyIdOf(spki),
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    publicKey: spki.toString('base64'),
  };
}

export function idOf(publicKeyBase64) {
  const der = Buffer.from(publicKeyBase64, 'base64');

  createPublicKey({ key: der, format: 'der', type: 'spki' }); // throws when it is not a public key

  return keyIdOf(der);
}

function main(argv) {
  const [command, argument] = argv;

  if (command === 'generate') {
    const keys = generateKeys();

    console.log(`key id:      ${keys.keyId}`);
    console.log('');
    console.log('PRIVATE — bridge env REPORTS_RELEASE_SIGNING_KEYS (secret; add to the list, comma-separated):');
    console.log(keys.privateKey);
    console.log('');
    console.log('PUBLIC — reports/packages/server/src/updates/trusted-keys.ts (add to TRUSTED_RELEASE_KEYS):');
    console.log(`'${keys.publicKey}',`);

    return 0;
  }

  if (command === 'id' && argument) {
    try {
      console.log(idOf(argument));

      return 0;
    } catch {
      console.error('not an Ed25519/SPKI public key in base64');

      return 1;
    }
  }

  console.error('usage: node scripts/release-keys.mjs generate | id <public key>');

  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
