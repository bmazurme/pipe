// Tests for scripts/apply-overrides.mjs: node --test scripts/apply-overrides.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { applyRoot, isRange, nameOf, overrideRules, reachable, resolveDep, satisfies, transplant, violations } from './apply-overrides.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = (version, extra = {}) => ({ version, resolved: `https://registry/x-${version}.tgz`, integrity: `sha512-${version}`, ...extra });

describe('semver', () => {
  const cases = [
    ['0.12.5', '^0.12.5', true],
    ['0.10.14', '^0.12.5', false],
    ['0.12.9', '^0.12.5', true],
    ['0.13.0', '^0.12.5', false],
    ['4.3.3', '^4.3.3', true],
    ['4.3.2', '^4.3.3', false],
    ['5.0.0', '^4.3.3', false],
    ['0.0.3', '^0.0.3', true],
    ['0.0.4', '^0.0.3', false],
    ['1.2.9', '~1.2.3', true],
    ['1.3.0', '~1.2.3', false],
    ['8.1.1', '>=8.1.1', true],
    ['8.1.0', '>=8.1.1', false],
    ['2.5.0', '>=2.0.0 <3', true],
    ['3.0.0', '>=2.0.0 <3', false],
    ['1.9.0', '1.x', true],
    ['2.0.0', '1.x || 3', false],
    ['3.1.0', '1.x || 3', true],
    ['4.3.2', '4.3.2', true],
    ['4.3.2', '^4', true],
    ['1.5.0', '1.0.0 - 1.5.0', true],
    ['1.5.1', '1.0.0 - 1.5', true],
    ['1.6.0', '1.0.0 - 1.5', false],
    ['9.9.9', '*', true],
    ['4.0.0-rc.1', '^4.0.0', false],
    ['4.0.0-rc.2', '^4.0.0-rc.1', true],
  ];
  for (const [version, range, expected] of cases) {
    it(`${version} ${expected ? 'satisfies' : 'does not satisfy'} ${range}`, () => assert.equal(satisfies(version, range), expected));
  }

  it('tells a semver range from a spec it does not check', () => {
    for (const r of ['^1.2.3', '>=1 <2', '1.x || ^3', '*', '']) assert.equal(isRange(r), true, r);
    for (const r of ['$js-yaml', 'npm:other@^1', 'file:../x', 'latest', 'github:a/b']) assert.equal(isRange(r), false, r);
  });
});

describe('overrides', () => {
  it('reads plain, selector and nested rules', () => {
    const rules = overrideRules({ multer: '^2.5.0', 'js-yaml@^4': '^4.3.3', '@nestjs/swagger': { '.': '^11', 'js-yaml': '^5' } });
    assert.deepEqual(rules, [
      { name: 'multer', selector: null, spec: '^2.5.0', parent: null },
      { name: 'js-yaml', selector: '^4', spec: '^4.3.3', parent: null },
      { name: '@nestjs/swagger', selector: null, spec: '^11', parent: null },
      { name: 'js-yaml', selector: null, spec: '^5', parent: '@nestjs/swagger' },
    ]);
  });

  it('finds every copy an override rejects, honours the selector and the parent, and reports what it cannot check', () => {
    const lock = {
      packages: {
        '': {},
        'node_modules/js-yaml': pkg('4.3.2'),
        'node_modules/a/node_modules/js-yaml': pkg('3.14.0'),
        'node_modules/@nestjs/swagger': pkg('11.0.0'),
        'node_modules/@nestjs/swagger/node_modules/js-yaml': pkg('4.1.0'),
        'node_modules/unzipper': pkg('0.12.5'),
        'node_modules/self': { resolved: 'apps/self', link: true },
      },
    };
    const rules = overrideRules({ 'js-yaml@^4': '^4.3.3', unzipper: '^0.12.5', '@nestjs/swagger': { 'js-yaml': '^5' }, other: '$self' });
    const { found, unchecked } = violations(lock, rules);
    assert.deepEqual(
      found.map((v) => `${v.key}@${v.version}`),
      ['node_modules/js-yaml@4.3.2', 'node_modules/@nestjs/swagger/node_modules/js-yaml@4.1.0', 'node_modules/@nestjs/swagger/node_modules/js-yaml@4.1.0'],
    );
    assert.deepEqual(unchecked.map((r) => r.name), ['other']);
  });

  it('knows package names, scoped ones too', () => {
    assert.equal(nameOf('node_modules/a/node_modules/@s/b'), '@s/b');
    assert.equal(nameOf('apps/backend'), null);
    assert.equal(nameOf(''), null);
  });
});

describe('the lockfile graph', () => {
  const packages = {
    '': { workspaces: ['apps/*'], devDependencies: { tool: '^1' } },
    'apps/web': { dependencies: { lib: '^1', shared: '*' } },
    '../shared': { dependencies: { tiny: '^1' } },
    'node_modules/web': { resolved: 'apps/web', link: true },
    'node_modules/shared': { resolved: '../shared', link: true },
    'node_modules/tool': pkg('1.0.0'),
    'node_modules/lib': pkg('1.0.0', { dependencies: { dep: '^2' } }),
    'node_modules/dep': pkg('1.0.0'),
    'node_modules/lib/node_modules/dep': pkg('2.0.0'),
    'node_modules/tiny': pkg('1.0.0'),
    'node_modules/orphan': pkg('1.0.0'),
  };

  it('resolves like Node: nested first, then up, following links', () => {
    assert.equal(resolveDep(packages, 'node_modules/lib', 'dep'), 'node_modules/lib/node_modules/dep');
    assert.equal(resolveDep(packages, 'apps/web', 'lib'), 'node_modules/lib');
    assert.equal(resolveDep(packages, 'apps/web', 'shared'), '../shared');
    assert.equal(resolveDep(packages, '../shared', 'tiny'), 'node_modules/tiny');
    assert.equal(resolveDep(packages, 'apps/web', 'nothing'), null);
  });

  it('reaches everything used from the root, its workspaces and its file: targets, and nothing else', () => {
    const seen = reachable(packages);
    assert.deepEqual(
      Object.keys(packages).filter((k) => !seen.has(k)),
      ['node_modules/dep', 'node_modules/orphan'],
    );
  });
});

describe('transplant', () => {
  const current = {
    '': { dependencies: { exceljs: '^4', other: '^1' } },
    'node_modules/exceljs': pkg('4.4.0', { dependencies: { unzipper: '^0.10.11' } }),
    'node_modules/unzipper': pkg('0.10.14', { dependencies: { fstream: '^1', bluebird: '~3.4.1' } }),
    'node_modules/unzipper/node_modules/readable-stream': pkg('2.3.8'),
    'node_modules/fstream': pkg('1.0.12'),
    'node_modules/bluebird': pkg('3.4.7'),
    'node_modules/other': pkg('1.0.0', { dependencies: { bluebird: '^3.4.0' } }),
    'node_modules/fs-extra': pkg('8.1.0'),
  };
  const fresh = {
    '': current[''],
    'node_modules/exceljs': current['node_modules/exceljs'],
    'node_modules/unzipper': pkg('0.12.5', { dependencies: { bluebird: '~3.7.2', 'fs-extra': '^11', 'node-int64': '^0.4' } }),
    'node_modules/unzipper/node_modules/bluebird': pkg('3.7.2'),
    'node_modules/bluebird': pkg('3.4.7'),
    'node_modules/fs-extra': pkg('11.3.1'),
    'node_modules/node-int64': pkg('0.4.0'),
    'node_modules/other': current['node_modules/other'],
  };

  it('takes only the overridden package from the fresh resolution, brings what it newly needs and drops what nothing uses', () => {
    const out = transplant(current, fresh, ['unzipper']);
    assert.equal(out['node_modules/unzipper'].version, '0.12.5');
    assert.equal(out['node_modules/unzipper/node_modules/bluebird'].version, '3.7.2');
    // fs-extra 8 is taken at the top by nothing here, so it went; 11 comes in nested, since the top place was taken while it was being placed
    assert.equal(out['node_modules/node-int64'].version, '0.4.0');
    assert.equal(resolveDep(out, 'node_modules/unzipper', 'fs-extra') !== null, true);
    assert.equal(out[resolveDep(out, 'node_modules/unzipper', 'fs-extra')].version, '11.3.1');
    // the old version's own dependencies are gone, a shared one that is still used stays
    assert.equal(out['node_modules/fstream'], undefined);
    assert.equal(out['node_modules/unzipper/node_modules/readable-stream'], undefined);
    assert.equal(out['node_modules/bluebird'].version, '3.4.7');
    // untouched entries are the same objects
    assert.equal(out['node_modules/other'], current['node_modules/other']);
  });

  it('refuses when its own reading of the lockfile disagrees with it (many entries it thinks nothing uses)', () => {
    const many = { ...current };
    for (let i = 0; i < 11; i++) many[`node_modules/stray-${i}`] = pkg('1.0.0');
    assert.throws(() => transplant(many, fresh, ['unzipper']), /disagrees with npm/);
  });

  it('refuses when a dependency can be found nowhere', () => {
    const broken = { ...fresh, 'node_modules/unzipper': pkg('0.12.5', { dependencies: { missing: '^1' } }) };
    assert.throws(() => transplant(current, broken, ['unzipper']), /needs missing@\^1/);
  });
});

describe('a root', () => {
  function root(overrides, packages) {
    const dir = mkdtempSync(join(tmpdir(), 'apply-overrides-test-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'r', dependencies: { a: '^1' }, overrides }));
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ name: 'r', lockfileVersion: 3, packages }));
    return dir;
  }
  const locked = { '': { dependencies: { a: '^1' } }, 'node_modules/a': pkg('1.0.0', { dependencies: { b: '^1' } }), 'node_modules/b': pkg('1.0.0') };

  it('--check says which entry breaks which override and how to fix it, exit 1; nothing runs npm', () => {
    const dir = root({ b: '^1.2.0' }, locked);
    try {
      const r = applyRoot(dir, { check: true, label: 'x', run: () => assert.fail('npm must not run in --check') });
      assert.equal(r.code, 1);
      assert.match(r.lines.join('\n'), /VIOLATES x node_modules\/b 1\.0\.0 — the override wants \^1\.2\.0/);
      assert.match(r.lines.join('\n'), /node scripts\/apply-overrides\.mjs x/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fixing resolves the copied package.json files from scratch and writes only the overridden entry', () => {
    const dir = root({ b: '^1.2.0' }, locked);
    try {
      let copied;
      const run = (cmd, args, cwd) => {
        assert.deepEqual([cmd, ...args], ['npm', 'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']);
        copied = readdirSync(cwd);
        writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify({ packages: { ...locked, 'node_modules/a': pkg('1.9.0', { dependencies: { b: '^1' } }), 'node_modules/b': pkg('1.2.3') } }));
      };
      const r = applyRoot(dir, { label: 'x', run });
      assert.equal(r.code, 0, r.lines.join('\n'));
      assert.deepEqual(copied.sort(), ['package.json']);
      const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
      assert.equal(lock.packages['node_modules/b'].version, '1.2.3');
      assert.equal(lock.packages['node_modules/a'].version, '1.0.0', 'a package the override does not name keeps its locked version');
      assert.equal(applyRoot(dir, { check: true, label: 'x' }).code, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a root whose lockfile obeys its overrides is OK', () => {
    const dir = root({ b: '^1' }, locked);
    try {
      assert.equal(applyRoot(dir, { check: true, label: 'x' }).code, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the repository', () => {
  it('every npm root\'s lockfile obeys its overrides', () => {
    for (const r of ['.', 'bridge', 'reports']) {
      const result = applyRoot(join(REPO, r), { check: true, label: r });
      assert.equal(result.code, 0, result.lines.join('\n'));
    }
  });

  // The unzipper override (^0.12.5, GHSA-2756-j7rr-9464) breaks exceljs 4.4.0's STREAMING reader (WorkbookReader: "Cannot read properties
  // of undefined (reading 'sheets')"); Workbook.xlsx.load/readFile and every writer are fine. Nothing here streams xlsx — keep it that way,
  // or drop the override and take the advisory back into scripts/audit-exceptions.json.
  it('nothing reads xlsx through exceljs\'s streaming reader (it does not work with the overridden unzipper)', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (['node_modules', 'dist', 'build', 'coverage'].includes(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name) && /WorkbookReader|WorksheetReader|stream\.xlsx/.test(readFileSync(path, 'utf8'))) offenders.push(path);
      }
    };
    for (const d of ['bridge/apps', 'reports/packages']) walk(join(REPO, d));
    assert.deepEqual(offenders, []);
  });
});
