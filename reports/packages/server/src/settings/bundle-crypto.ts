import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

// Passphrase-sealed settings bundle: bridge only ever stores this opaque envelope,
// so it never sees the dictionary, the GitLab token or the parcel private key.
export const MIN_PASSPHRASE_LENGTH = 12;

const WRONG_PASSPHRASE = 'неверная парольная фраза';

interface SealedBundle {
  v: 1;
  kdf: 'scrypt';
  salt: string;
  iv: string;
  tag: string;
  ct: string;
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32);
}

export function sealBundle(json: string, passphrase: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  const ct = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
  const sealed: SealedBundle = {
    v: 1,
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };

  return JSON.stringify(sealed);
}

export function isSealedBundle(value: unknown): value is SealedBundle {
  const sealed = value as Partial<SealedBundle> | null;

  return Boolean(
    sealed
      && typeof sealed === 'object'
      && sealed.v === 1
      && sealed.kdf === 'scrypt'
      && typeof sealed.salt === 'string'
      && typeof sealed.iv === 'string'
      && typeof sealed.tag === 'string'
      && typeof sealed.ct === 'string',
  );
}

export function openBundle(payload: string, passphrase: string): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error('Повреждённые данные бэкапа');
  }

  if (!isSealedBundle(parsed)) {
    throw new Error('Повреждённые данные бэкапа');
  }

  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      deriveKey(passphrase, Buffer.from(parsed.salt, 'base64')),
      Buffer.from(parsed.iv, 'base64'),
    );

    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));

    return Buffer.concat([decipher.update(Buffer.from(parsed.ct, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(WRONG_PASSPHRASE);
  }
}
