import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { walkProjectFiles } from './walk';

describe('walkProjectFiles (reports)', () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'reports-walk-'));
    for (const file of [
      'src/a.ts',
      'package.json',
      '.env',
      '.env.local',
      '.env.example',
      'packages/server/.env',
      'packages/server/.env.production',
      'node_modules/pkg/.env',
      '.git/.env',
      '.gitlab-ci.yml',
      'notes.envelope.txt',
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), 'x');
    }
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('packs .env files at any depth by default, next to the usual files', async () => {
    const files = (await walkProjectFiles({ path: root })).sort();

    expect(files).toEqual(
      ['.env', '.env.example', '.env.local', 'package.json', 'packages/server/.env', 'packages/server/.env.production', 'src/a.ts'].sort(),
    );
  });

  it('packs them when the project has its own include that says nothing about them', async () => {
    const files = await walkProjectFiles({ path: root, include: ['src/**'] });

    expect(files).toContain('.env');
    expect(files).toContain('packages/server/.env');
    expect(files).toContain('src/a.ts');
    expect(files).not.toContain('package.json');
  });

  it('keeps out what the project excludes', async () => {
    const files = await walkProjectFiles({ path: root, exclude: ['**/node_modules/**', '**/.env', '**/.env.*'] });

    expect(files.filter((file) => /(^|\/)\.env/.test(file))).toEqual([]);
    expect(files).toContain('src/a.ts');
  });

  it('can keep out a single env file and leave the others', async () => {
    const files = await walkProjectFiles({ path: root, exclude: ['**/node_modules/**', '**/.env.local', 'packages/server/**'] });

    expect(files).toContain('.env');
    expect(files).toContain('.env.example');
    expect(files).not.toContain('.env.local');
    expect(files).not.toContain('packages/server/.env');
  });

  it('never reaches into node_modules or .git through the env patterns, even with a custom exclude', async () => {
    const files = await walkProjectFiles({ path: root, exclude: ['**/dist/**'] });

    expect(files).not.toContain('node_modules/pkg/.env');
    expect(files).not.toContain('.git/.env');
  });

  it('lists a file once when the include already names it', async () => {
    const files = await walkProjectFiles({ path: root, include: ['.env', '**/*.ts'] });

    expect(files.filter((file) => file === '.env')).toHaveLength(1);
  });

  it('does not pick up files that merely contain «env»', async () => {
    const files = await walkProjectFiles({ path: root, include: ['**/*.txt'] });

    expect(files).toContain('notes.envelope.txt');
    expect(files).not.toContain('.gitlab-ci.yml');
  });
});
