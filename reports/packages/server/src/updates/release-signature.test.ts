import { createHash, generateKeyPairSync, sign } from 'crypto';
import { describe, expect, it } from 'vitest';

import { keyIdOf, releaseStatement, verifyReleaseSignature } from './release-signature';

const newKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });

  return { privateKey, trusted: spki.toString('base64'), keyId: keyIdOf(spki) };
};

const MANIFEST = Buffer.from('{"releaseId":"rid","files":["a"]}');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const signWith = (key: ReturnType<typeof newKey>, releaseId = 'rid', manifest = MANIFEST) =>
  `${key.keyId}:${sign(null, releaseStatement(releaseId, digest(manifest)), key.privateKey).toString('base64')}`;

describe('verifyReleaseSignature', () => {
  it('lets a release through when no key is trusted (the check is not turned on)', () => {
    expect(verifyReleaseSignature({ releaseId: 'rid', manifestBytes: MANIFEST, signatures: [], trustedKeys: [] })).toEqual({ ok: true, signed: false });
  });

  it('accepts a signature of a trusted key and says which', () => {
    const key = newKey();

    expect(verifyReleaseSignature({ releaseId: 'rid', manifestBytes: MANIFEST, signatures: [signWith(key)], trustedKeys: [key.trusted] })).toEqual({ ok: true, signed: true, keyId: key.keyId });
  });

  it('accepts when ANY trusted key of the pool matches any of the signatures (rotation)', () => {
    const [old, next, stranger] = [newKey(), newKey(), newKey()];
    const result = verifyReleaseSignature({
      releaseId: 'rid',
      manifestBytes: MANIFEST,
      signatures: [signWith(stranger), signWith(next)],
      trustedKeys: [old.trusted, next.trusted],
    });

    expect(result).toMatchObject({ ok: true, signed: true, keyId: next.keyId });
  });

  it('refuses an unsigned release when keys are trusted', () => {
    const result = verifyReleaseSignature({ releaseId: 'rid', manifestBytes: MANIFEST, signatures: [], trustedKeys: [newKey().trusted] });

    expect(result).toMatchObject({ ok: false });
    expect((result as { reason: string }).reason).toMatch(/не подписан/);
  });

  it('refuses a signature of a key that is not trusted', () => {
    expect(verifyReleaseSignature({ releaseId: 'rid', manifestBytes: MANIFEST, signatures: [signWith(newKey())], trustedKeys: [newKey().trusted] })).toMatchObject({ ok: false });
  });

  it('refuses when the release id or the manifest differs from what was signed', () => {
    const key = newKey();
    const signature = signWith(key);

    expect(verifyReleaseSignature({ releaseId: 'other', manifestBytes: MANIFEST, signatures: [signature], trustedKeys: [key.trusted] })).toMatchObject({ ok: false });
    expect(verifyReleaseSignature({ releaseId: 'rid', manifestBytes: Buffer.from('{"files":["a","b"]}'), signatures: [signature], trustedKeys: [key.trusted] })).toMatchObject({ ok: false });
  });

  it('survives garbage: an unreadable trusted key, a malformed signature', () => {
    const key = newKey();

    expect(
      verifyReleaseSignature({ releaseId: 'rid', manifestBytes: MANIFEST, signatures: ['nonsense', `${key.keyId}:!!!`, signWith(key)], trustedKeys: ['not a key', key.trusted] }),
    ).toMatchObject({ ok: true, signed: true });
    expect(verifyReleaseSignature({ releaseId: 'rid', manifestBytes: MANIFEST, signatures: ['nonsense', `${key.keyId}:!!!`], trustedKeys: ['not a key', key.trusted] })).toMatchObject({ ok: false });
  });
});
