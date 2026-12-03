// node infra/pi-apps/places-buckets.test.js — the export/import stream against an in-memory store (no network, no minio package)
'use strict';
const assert = require('node:assert');
const { Readable, PassThrough } = require('node:stream');
const { exportAll, importAll, summary } = require('./places-buckets.js');

function fakeStore(initial) {
  const buckets = new Map(Object.entries(initial).map(([b, objs]) => [b, new Map(Object.entries(objs))]));
  return {
    buckets,
    async bucketExists(b) { return buckets.has(b); },
    async makeBucket(b) { buckets.set(b, new Map()); },
    listObjectsV2(b) { return Readable.from([...buckets.get(b)].map(([name, o]) => ({ name, size: o.data.length }))); },
    async statObject(b, n) { return { size: buckets.get(b).get(n).data.length, metaData: { 'content-type': buckets.get(b).get(n).type } }; },
    async getObject(b, n) { return Readable.from([buckets.get(b).get(n).data]); },
    async putObject(b, n, data, size, meta) { assert.strictEqual(size, data.length); buckets.get(b).set(n, { data: Buffer.from(data), type: meta['Content-Type'] }); return { etag: 'x' }; },
  };
}
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0a, 0x0a, 0x00, 0xff, 10, 10, 10]); // newlines and zeros inside: the framing must not care
const big = Buffer.alloc(300000, 7);
const src = () => fakeStore({ covers: { 'a.png': { data: png, type: 'image/png' }, 'big.bin': { data: big, type: 'application/octet-stream' } }, slides: {}, avatars: { 'u 1.jpg': { data: Buffer.from('jpg'), type: 'image/jpeg' } } });
const capture = async (client, buckets) => { const out = new PassThrough(); const chunks = []; out.on('data', (c) => chunks.push(c)); const r = await exportAll(client, out, buckets); out.end(); return { r, buf: Buffer.concat(chunks) }; };
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('export then import: every object, bytes and content type survive (newlines inside a file, an empty bucket, a name with a space)', async () => {
  const { r, buf } = await capture(src(), ['covers', 'slides', 'avatars']);
  assert.deepStrictEqual(r, { count: 3, bytes: png.length + big.length + 3 });
  const dst = fakeStore({});
  // delivered in awkward pieces, so the reader has to join them
  const pieces = []; for (let i = 0; i < buf.length; i += 7) pieces.push(buf.subarray(i, i + 7));
  const got = await importAll(dst, Readable.from(pieces), ['covers', 'slides', 'avatars']);
  assert.strictEqual(got.count, 3);
  assert.ok(dst.buckets.get('covers').get('a.png').data.equals(png) && dst.buckets.get('covers').get('a.png').type === 'image/png');
  assert.ok(dst.buckets.get('covers').get('big.bin').data.equals(big));
  assert.ok(dst.buckets.get('avatars').has('u 1.jpg'));
  assert.strictEqual(dst.buckets.get('slides').size, 0);
});
t('import creates a bucket that is missing', async () => { const { buf } = await capture(src(), ['covers']); const dst = fakeStore({}); await importAll(dst, Readable.from([buf]), ['covers']); assert.ok(dst.buckets.has('covers')); });
t('import is repeatable (the same stream again overwrites, nothing doubles)', async () => { const { buf } = await capture(src(), ['covers']); const dst = fakeStore({}); await importAll(dst, Readable.from([buf]), ['covers']); await importAll(dst, Readable.from([buf]), ['covers']); assert.strictEqual(dst.buckets.get('covers').size, 2); });
t('a stream cut in the middle of an object is an error', async () => { const { buf } = await capture(src(), ['covers']); await assert.rejects(importAll(fakeStore({}), Readable.from([buf.subarray(0, 120)]), ['covers']), /ended/); });
t('a stream cut exactly between two objects (no end line) is an error', async () => {
  const { buf } = await capture(src(), ['covers']); const firstEnd = buf.indexOf(10) + 1 + png.length;
  await assert.rejects(importAll(fakeStore({}), Readable.from([buf.subarray(0, firstEnd)]), ['covers']), /without its end line/);
});
t('an end line with the wrong count is an error', async () => { const { buf } = await capture(src(), ['covers']); const bad = Buffer.concat([buf.subarray(0, buf.lastIndexOf('{"end"'))]); await assert.rejects(importAll(fakeStore({}), Readable.from([Buffer.concat([bad, Buffer.from('{"end":true,"count":5}\n')])]), ['covers']), /says 5/); });
t('an object of a bucket that was not asked for is refused', async () => { const { buf } = await capture(src(), ['covers', 'avatars']); await assert.rejects(importAll(fakeStore({}), Readable.from([buf]), ['covers']), /not one of/); });
t('export of a missing bucket is an error, not an empty result', async () => { await assert.rejects(capture(fakeStore({}), ['covers']), /does not exist/); });
t('summary counts objects and bytes, and marks a missing bucket', async () => { assert.deepStrictEqual(await summary(src(), ['covers', 'nope']), [{ bucket: 'covers', objects: 2, bytes: png.length + big.length }, { bucket: 'nope', objects: null, bytes: null }]); });

(async () => { let failed = 0; for (const [name, fn] of tests) { try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     | ' + e.message); } } console.log(`\npassed ${tests.length - failed}, failed ${failed}`); process.exit(failed ? 1 : 0); })();
