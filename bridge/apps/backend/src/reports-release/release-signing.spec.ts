import { generateKeyPairSync, verify } from 'node:crypto';

import {
  keyIdOfPublicDer,
  parseSigningKeys,
  releaseStatement,
  signRelease,
} from './release-signing';

const generate = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');

  return {
    publicKey,
    env: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    keyId: keyIdOfPublicDer(publicKey.export({ format: 'der', type: 'spki' })),
  };
};

describe('release-signing', () => {
  it('reads keys separated by comma, space or newline and names each by its public key', () => {
    const [a, b, c] = [generate(), generate(), generate()];
    const { keys, invalid } = parseSigningKeys(`${a.env}, ${b.env}\n${c.env}`);

    expect(invalid).toEqual([]);
    expect(keys.map((key) => key.keyId)).toEqual([a.keyId, b.keyId, c.keyId]);
  });

  it('reports the position of an unreadable or non-Ed25519 key, never its content', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ format: 'der', type: 'pkcs8' })
      .toString('base64');
    const { keys, invalid } = parseSigningKeys(
      `garbage ${generate().env} ${rsa}`,
    );

    expect(keys).toHaveLength(1);
    expect(invalid).toEqual([1, 3]);
  });

  it('treats nothing configured as no keys', () => {
    expect(parseSigningKeys(undefined)).toEqual({ keys: [], invalid: [] });
    expect(parseSigningKeys('  ')).toEqual({ keys: [], invalid: [] });
  });

  it('a signature verifies for its statement only, with the release id and the manifest both counted', () => {
    const pair = generate();
    const { keys } = parseSigningKeys(pair.env);
    const [entry] = signRelease(keys, 'rid', 'mdigest');
    const [keyId, signature] = entry.split(':');
    const check = (statement: Buffer) =>
      verify(null, statement, pair.publicKey, Buffer.from(signature, 'base64'));

    expect(keyId).toBe(pair.keyId);
    expect(check(releaseStatement('rid', 'mdigest'))).toBe(true);
    expect(check(releaseStatement('rid2', 'mdigest'))).toBe(false);
    expect(check(releaseStatement('rid', 'other'))).toBe(false);
  });
});
