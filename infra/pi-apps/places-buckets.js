// Copies the files of places between two S3 stores through a stream, using the `minio` client that the places API already has in its image — no new tools on the VM or the boards.
// It is not run by hand: places-data.sh sends it into the API's container (`docker exec … node -e <this file>`), where MINIO_* already point at the right store.
//
//   PLACES_MODE=export   writes the objects of the buckets to stdout:  one JSON line per object {b,n,s,t}, then s raw bytes; a last line {"end":true,"count":N}
//   PLACES_MODE=import   reads that from stdin and puts every object (a stream without its end line, or with a wrong count, is an error); creates a missing bucket first
//   PLACES_MODE=list     prints «bucket objects bytes» per bucket
//
// The buckets are PLACES_BUCKETS (default: main tmp covers slides avatars — what the API uses; `notes-images` belongs to another app and is not touched).
'use strict';

const DEFAULT_BUCKETS = ['main', 'tmp', 'covers', 'slides', 'avatars'];

async function listAll(client, bucket) {
  const out = [];
  for await (const o of client.listObjectsV2(bucket, '', true)) if (o.name) out.push({ name: o.name, size: o.size });
  return out;
}

async function readAll(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function write(out, buf) {
  if (!out.write(buf)) await new Promise((resolve) => out.once('drain', resolve));
}

async function exportAll(client, out, buckets) {
  let count = 0, bytes = 0;
  for (const b of buckets) {
    if (!(await client.bucketExists(b))) throw new Error(`bucket ${b} does not exist`);
    for (const o of await listAll(client, b)) {
      const stat = await client.statObject(b, o.name);
      const data = await readAll(await client.getObject(b, o.name));
      if (data.length !== o.size) throw new Error(`${b}/${o.name}: listed ${o.size} bytes, read ${data.length}`);
      await write(out, Buffer.from(JSON.stringify({ b, n: o.name, s: data.length, t: (stat.metaData && (stat.metaData['content-type'] || stat.metaData['Content-Type'])) || 'application/octet-stream' }) + '\n'));
      await write(out, data);
      count++; bytes += data.length;
    }
  }
  await write(out, Buffer.from(JSON.stringify({ end: true, count }) + '\n'));
  return { count, bytes };
}

// objects of the stream, one at a time; throws on a cut-off stream
async function* readObjects(input) {
  const it = input[Symbol.asyncIterator]();
  let buf = Buffer.alloc(0);
  const more = async () => { const r = await it.next(); if (r.done) return false; buf = Buffer.concat([buf, r.value]); return true; };
  for (;;) {
    let nl;
    while ((nl = buf.indexOf(10)) < 0) if (!(await more())) throw new Error('the stream ended without its end line (truncated)');
    const head = JSON.parse(buf.subarray(0, nl).toString());
    buf = buf.subarray(nl + 1);
    if (head.end) { yield { end: head }; return; }
    while (buf.length < head.s) if (!(await more())) throw new Error(`the stream ended inside ${head.b}/${head.n}`);
    yield { head, data: Buffer.from(buf.subarray(0, head.s)) };
    buf = buf.subarray(head.s);
  }
}

async function importAll(client, input, buckets) {
  let count = 0, bytes = 0, ended = null;
  for (const b of buckets) if (!(await client.bucketExists(b))) await client.makeBucket(b);
  for await (const item of readObjects(input)) {
    if (item.end) { ended = item.end; break; }
    const { head, data } = item;
    if (!buckets.includes(head.b)) throw new Error(`the stream holds an object of the bucket ${head.b}, which is not one of ${buckets.join(', ')}`);
    await client.putObject(head.b, head.n, data, data.length, { 'Content-Type': head.t });
    count++; bytes += data.length;
  }
  if (!ended) throw new Error('the stream ended without its end line');
  if (ended.count !== count) throw new Error(`the end line says ${ended.count} objects, ${count} were imported`);
  return { count, bytes };
}

async function summary(client, buckets) {
  const rows = [];
  for (const b of buckets) {
    if (!(await client.bucketExists(b))) { rows.push({ bucket: b, objects: null, bytes: null }); continue; }
    const all = await listAll(client, b);
    rows.push({ bucket: b, objects: all.length, bytes: all.reduce((n, o) => n + o.size, 0) });
  }
  return rows;
}

async function main() {
  const Minio = require('minio');
  const client = new Minio.Client({
    endPoint: process.env.MINIO_ENDPOINT, port: +process.env.MINIO_PORT, accessKey: process.env.MINIO_ACCESS_KEY, secretKey: process.env.MINIO_SECRET_KEY,
    useSSL: false, region: process.env.MINIO_REGION || undefined,
  });
  const buckets = (process.env.PLACES_BUCKETS || DEFAULT_BUCKETS.join(' ')).split(/[\s,]+/).filter(Boolean);
  const mode = process.env.PLACES_MODE;
  if (mode === 'export') { const r = await exportAll(client, process.stdout, buckets); console.error(`exported ${r.count} objects, ${r.bytes} bytes`); }
  else if (mode === 'import') { const r = await importAll(client, process.stdin, buckets); console.error(`imported ${r.count} objects, ${r.bytes} bytes`); }
  else if (mode === 'list') { for (const r of await summary(client, buckets)) console.log(`${r.bucket} ${r.objects === null ? 'MISSING' : r.objects} ${r.bytes === null ? '-' : r.bytes}`); }
  else throw new Error('PLACES_MODE must be export, import or list');
}

module.exports = { exportAll, importAll, summary, readObjects, DEFAULT_BUCKETS };
if (process.env.PLACES_RUN) main().catch((e) => { console.error('FAILED: ' + e.message); process.exit(1); });
