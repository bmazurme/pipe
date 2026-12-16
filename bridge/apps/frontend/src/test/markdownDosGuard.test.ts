// S4: why the «high» advisories on markdown-it / linkify-it (reached through @gravity-ui/aikit → @diplodoc/transform 4) are not
// reachable from this app, and a tripwire for the day that stops being true.
//
//  · GHSA-r7fv-28h4-cvq7 (smartquotes) needs markdown-it's `typographer: true`. @diplodoc/transform builds MarkdownIt with
//    `{ html, linkify, highlight, breaks }` only, so the option is never on and cannot be switched on through transform's options.
//  · GHSA-22p9-wv53-3rq4 / GHSA-v245-v573-v5vm (linkify-it) need `linkify: true`. transform defaults it to false, and neither the app
//    nor aikit passes it.
//
// The fix itself is not available: transform 5 (markdown-it 15) drops the `lib/plugins.js` entry aikit imports and needs Node 24;
// forcing markdown-it 14 with an override breaks transform 4's deep `markdown-it/lib/token` imports (checked: MODULE_NOT_FOUND).
// If this file fails after an upgrade, the exceptions in scripts/audit-exceptions.json no longer describe the app — re-evaluate them.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

function sourceFiles(dir: string, extensions: string[]): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);

    if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(full, extensions);

    return extensions.some((extension) => name.endsWith(extension)) ? [full] : [];
  });
}

describe('markdown-it / linkify-it advisories stay unreachable (S4)', () => {
  it('@diplodoc/transform builds MarkdownIt without typographer, and with linkify off unless asked', () => {
    const mdSource = readFileSync(require.resolve('@diplodoc/transform/lib/md.js'), 'utf8');
    const constructorCall = /new \w+\.default\(\{([^}]*)\}\)/.exec(mdSource)?.[1] ?? '';

    expect(constructorCall, 'could not find the MarkdownIt constructor call in transform/lib/md.js').not.toBe('');
    expect(constructorCall).not.toMatch(/typographer/);
    expect(mdSource).toMatch(/linkify = false/);
  });

  it('the app does not turn linkify or typographer on', () => {
    const appSources = sourceFiles(path.resolve(__dirname, '..'), ['.ts', '.tsx']).filter(
      (file) => !/\.test\.tsx?$/.test(file) && !file.endsWith('markdownDosGuard.test.ts'),
    );

    expect(appSources.length).toBeGreaterThan(20);
    const offenders = appSources.filter((file) => /linkify|typographer/.test(readFileSync(file, 'utf8')));

    expect(offenders).toEqual([]);
  });

  it('aikit does not turn them on either', () => {
    const aikitRoot = path.dirname(require.resolve('@gravity-ui/aikit/package.json'));
    const built = sourceFiles(path.join(aikitRoot, 'build', 'esm'), ['.js']);

    expect(built.length).toBeGreaterThan(20);
    const offenders = built.filter((file) => /linkify|typographer/.test(readFileSync(file, 'utf8')));

    expect(offenders.map((file) => path.relative(aikitRoot, file))).toEqual([]);
  });

  it('crafted text of the advisories renders in linear time with the options aikit passes', async () => {
    const transformModule = await import('@diplodoc/transform');
    const transform = (transformModule.default ?? transformModule) as unknown as (input: string, options: object) => unknown;
    const plugins = (await import('@diplodoc/transform/lib/plugins.js')) as { default?: unknown[] };
    const options = { plugins: plugins.default ?? plugins };
    const inputs = ['"a '.repeat(32000) + "b' ".repeat(32000), '\'a '.repeat(32000) + 'b" '.repeat(32000), 'mailto:'.repeat(40000) + ' a@'.repeat(40000)];

    for (const input of inputs) {
      const started = performance.now();
      transform(input, options);

      // Quadratic behaviour on inputs this size takes tens of seconds; linear takes well under one.
      expect(performance.now() - started).toBeLessThan(5000);
    }
  }, 60_000);
});
