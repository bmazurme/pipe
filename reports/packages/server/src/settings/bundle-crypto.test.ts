import { describe, expect, it } from 'vitest';

import { openBundle, sealBundle } from './bundle-crypto';

const pass = 'correct horse battery';

describe('bundle-crypto', () => {
  it('round-trips and hides the plaintext', () => {
    const json = JSON.stringify({ token: 'glpat-secret', k: '-----BEGIN PRIVATE KEY-----' });
    const sealed = sealBundle(json, pass);

    expect(sealed).not.toContain('glpat-secret');
    expect(sealed).not.toContain('PRIVATE KEY');
    expect(JSON.parse(sealed)).toMatchObject({ v: 1, kdf: 'scrypt' });
    expect(openBundle(sealed, pass)).toBe(json);
  });

  it('rejects a wrong passphrase', () => {
    expect(() => openBundle(sealBundle('{}', pass), 'another passphrase!')).toThrow('неверная парольная фраза');
  });

  it('rejects tampered ciphertext and tag', () => {
    const sealed = JSON.parse(sealBundle('{"a":1}', pass));
    const flip = (b64: string) => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] ^= 1;
      return buf.toString('base64');
    };

    expect(() => openBundle(JSON.stringify({ ...sealed, ct: flip(sealed.ct) }), pass)).toThrow('неверная парольная фраза');
    expect(() => openBundle(JSON.stringify({ ...sealed, tag: flip(sealed.tag) }), pass)).toThrow('неверная парольная фраза');
  });
});
