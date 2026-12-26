import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readSecretArg } from './secretInput.js';

test('"-" reads the trimmed first line from stdin, no warning', async () => {
  const warnings: string[] = [];
  const value = await readSecretArg('-', async () => 'brk_x\n', (m) => warnings.push(m));

  assert.equal(value, 'brk_x');
  assert.deepEqual(warnings, []);
});

test('a missing argument reads from stdin', async () => {
  assert.equal(await readSecretArg(undefined, async () => '  tok  \r\n', () => {}), 'tok');
});

test('a blank stdin value is an error', async () => {
  await assert.rejects(readSecretArg('-', async () => '  \n', () => {}), /blank/);
  await assert.rejects(readSecretArg(undefined, async () => '', () => {}), /blank/);
});

test('a direct argument is returned and warns about shell history', async () => {
  const warnings: string[] = [];
  const value = await readSecretArg(' brk_y ', async () => assert.fail('stdin must not be read'), (m) => warnings.push(m));

  assert.equal(value, 'brk_y');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /shell history/);
});
