import { createHash, createPublicKey, verify } from 'crypto';

// Mirrors bridge's reports-release/release-signing.ts: the statement a signature is over is the release id plus the hash of the
// release.json that came in the zip (release.json is left out of the id, but its `files` list decides what gets deleted here).
const DOMAIN = 'pipe-reports-release/v1';

export const releaseStatement = (releaseId: string, manifestSha256: string): Buffer => Buffer.from(`${DOMAIN}\n${releaseId}\n${manifestSha256}`, 'utf-8');

export const keyIdOf = (spkiDer: Buffer): string => createHash('sha256').update(spkiDer).digest('hex').slice(0, 8);

export type SignatureVerdict =
  // No trusted key is configured: nothing to check against, the release is let through (the caller logs it).
  | { ok: true; signed: false }
  | { ok: true; signed: true; keyId: string }
  | { ok: false; reason: string };

export interface VerifyInput {
  releaseId: string;
  manifestBytes: Buffer;
  /** `keyId:base64` entries, as bridge sends them. */
  signatures: readonly string[];
  /** Base64 SPKI DER Ed25519 public keys. */
  trustedKeys: readonly string[];
}

export function verifyReleaseSignature({ releaseId, manifestBytes, signatures, trustedKeys }: VerifyInput): SignatureVerdict {
  if (trustedKeys.length === 0) return { ok: true, signed: false };

  if (signatures.length === 0) {
    return { ok: false, reason: 'Релиз не подписан, а в reports заданы доверенные ключи — не обновляю. Задайте REPORTS_RELEASE_SIGNING_KEYS на bridge.' };
  }

  const statement = releaseStatement(releaseId, createHash('sha256').update(manifestBytes).digest('hex'));

  for (const spki of trustedKeys) {
    let publicKey;
    let keyId: string;

    try {
      const der = Buffer.from(spki, 'base64');

      publicKey = createPublicKey({ key: der, format: 'der', type: 'spki' });
      keyId = keyIdOf(der);
    } catch {
      // A key in the list that cannot be read is skipped, not a reason to stop trusting the others.
      continue;
    }

    for (const entry of signatures) {
      const separator = entry.indexOf(':');

      // A signature made with another key is not tried against this one (it would only fail).
      if (separator <= 0 || entry.slice(0, separator) !== keyId) continue;

      try {
        if (verify(null, statement, publicKey, Buffer.from(entry.slice(separator + 1), 'base64'))) return { ok: true, signed: true, keyId };
      } catch {
        // malformed signature — try the next one
      }
    }
  }

  return { ok: false, reason: 'Подпись релиза не совпала ни с одним доверенным ключом — не обновляю. Если ключи на bridge менялись, обновите reports вручную (git pull или архив).' };
}
