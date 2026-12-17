import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  sign,
} from 'node:crypto';

// Signed reports releases. reports updates itself by downloading a zip from bridge and replacing its own code with it, so
// whoever can serve that zip runs code on the owner's machine. The signature is what makes a stolen bridge key, a
// compromised bridge host or a man in the middle unable to do that: reports verifies it against public keys that came
// with the release already installed (reports/packages/server/src/updates/trusted-keys.ts).
//
// A POOL of keys, never one: every configured key signs every release, and reports accepts a release signed by any of
// the keys it trusts. Rotation is therefore: add the new key next to the old one, ship a release (signed by both) whose
// trusted-keys.ts lists the new one, and only after reports have taken it drop the old one.

const DOMAIN = 'pipe-reports-release/v1';

export interface SigningKey {
  /** First 8 hex characters of sha256 over the public key (SPKI DER) — what a signature says it was made with. */
  keyId: string;
  privateKey: KeyObject;
}

// What is signed: the content id of the release (a hash over every file but release.json) AND the hash of release.json
// itself — it is left out of the content id, yet its `files` list decides what the receiver deletes.
export function releaseStatement(
  releaseId: string,
  manifestSha256: string,
): Buffer {
  return Buffer.from(`${DOMAIN}\n${releaseId}\n${manifestSha256}`, 'utf-8');
}

export function keyIdOfPublicDer(spkiDer: Buffer): string {
  return createHash('sha256').update(spkiDer).digest('hex').slice(0, 8);
}

export interface ParsedSigningKeys {
  keys: SigningKey[];
  /** Entries that could not be read (never their content): their position, 1-based. */
  invalid: number[];
}

// REPORTS_RELEASE_SIGNING_KEYS: Ed25519 private keys, each as base64 of its PKCS#8 DER, separated by comma, space or newline.
export function parseSigningKeys(raw: string | undefined): ParsedSigningKeys {
  const keys: SigningKey[] = [];
  const invalid: number[] = [];
  const entries = (raw ?? '').split(/[\s,]+/).filter(Boolean);

  entries.forEach((entry, index) => {
    try {
      const privateKey = createPrivateKey({
        key: Buffer.from(entry, 'base64'),
        format: 'der',
        type: 'pkcs8',
      });

      if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('type');

      const publicDer = createPublicKey(privateKey).export({
        format: 'der',
        type: 'spki',
      });

      keys.push({ keyId: keyIdOfPublicDer(publicDer), privateKey });
    } catch {
      invalid.push(index + 1);
    }
  });

  return { keys, invalid };
}

// One signature per key, `keyId:base64`.
export function signRelease(
  keys: SigningKey[],
  releaseId: string,
  manifestSha256: string,
): string[] {
  const statement = releaseStatement(releaseId, manifestSha256);

  return keys.map(
    ({ keyId, privateKey }) =>
      `${keyId}:${sign(null, statement, privateKey).toString('base64')}`,
  );
}
