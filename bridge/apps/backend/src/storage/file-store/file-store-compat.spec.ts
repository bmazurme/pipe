import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, relative } from 'path';
import { Readable } from 'stream';

import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

import { LocalFileStore } from './local-file-store';
import { S3FileStore } from './s3-file-store';

// CLOUD-FIRST-PLAN D8: the VM keeps the uploads in a directory (STORAGE_DRIVER=local), the home may keep them in
// Garage (STORAGE_DRIVER=s3) — and the copies between the two (rsync of the directory, rclone of the bucket) only
// work if both drivers address a file by the SAME name: the key in the database, which is also the path below the
// directory. This pins that down with the real drivers, so a change to either one that broke it fails here.
const FILES: Record<string, string> = {
  'aaaa1111-0000-4000-8000-000000000001.zip': 'a parcel',
  'chat/bbbb2222-0000-4000-8000-000000000002.png': 'a chat attachment',
};

function walk(dir: string, root = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);

    return statSync(path).isDirectory()
      ? walk(path, root)
      : [relative(root, path).split('\\').join('/')];
  });
}

// An S3 whose objects are a map, with the commands S3FileStore sends.
function fakeBucket(objects: Map<string, Buffer>) {
  const send = jest.fn(async (command: unknown) => {
    const { Key, Body } = (command as { input: { Key: string; Body?: Buffer } })
      .input;

    if (command instanceof PutObjectCommand) {
      objects.set(Key, Buffer.from(Body as Buffer));

      return {};
    }

    const object = objects.get(Key);

    if (!object) {
      throw Object.assign(new Error('no such key'), {
        name: 'NoSuchKey',
        $metadata: { httpStatusCode: 404 },
      });
    }
    if (command instanceof HeadObjectCommand) {
      return { ContentLength: object.length };
    }
    if (command instanceof GetObjectCommand) {
      return { Body: Readable.from([object]) };
    }
    throw new Error('unexpected command');
  });

  return new S3FileStore(
    {
      endpoints: ['http://garage'],
      region: 'garage',
      bucket: 'bridge-uploads',
      accessKeyId: 'k',
      secretAccessKey: 's',
    },
    () => ({ send, config: {} }) as unknown as S3Client,
  );
}

describe('local and s3 file stores agree on what a key is', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'file-store-compat-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('a directory copied into a bucket (what rclone does) is readable by the s3 driver under the same keys', async () => {
    const local = new LocalFileStore(root);

    for (const [key, text] of Object.entries(FILES)) {
      await local.put(key, Buffer.from(text));
    }

    // the mirror: object key = the path below the directory
    const objects = new Map<string, Buffer>(
      walk(root).map((key) => [key, readFileSync(join(root, key))]),
    );
    const s3 = fakeBucket(objects);

    expect([...objects.keys()].sort()).toEqual(Object.keys(FILES).sort());
    for (const [key, text] of Object.entries(FILES)) {
      expect((await s3.readBytes(key)).toString()).toBe(text);
      expect(await s3.stat(key)).toEqual({ size: Buffer.byteLength(text) });
    }
  });

  it('a bucket copied into a directory (rclone back) is readable by the local driver under the same keys', async () => {
    const objects = new Map<string, Buffer>();
    const s3 = fakeBucket(objects);

    for (const [key, text] of Object.entries(FILES)) {
      await s3.put(key, Buffer.from(text));
    }

    // the copy back: file path = object key
    for (const [key, bytes] of objects) {
      mkdirSync(dirname(join(root, key)), { recursive: true });
      writeFileSync(join(root, key), bytes);
    }
    const local = new LocalFileStore(root);

    expect([...objects.keys()].sort()).toEqual(Object.keys(FILES).sort());
    for (const [key, text] of Object.entries(FILES)) {
      expect((await local.readBytes(key)).toString()).toBe(text);
      expect(await local.stat(key)).toEqual({ size: Buffer.byteLength(text) });
    }
  });

  it('the local driver keeps a key at <root>/<key>, with nothing added to the name', () => {
    const local = new LocalFileStore(root);

    for (const key of Object.keys(FILES)) {
      expect(relative(root, local.localPath(key)).split('\\').join('/')).toBe(
        key,
      );
    }
  });
});
