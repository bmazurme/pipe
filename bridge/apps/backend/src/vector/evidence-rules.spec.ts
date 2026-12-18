import { type RepoFact, evidenceOf, repoWeight } from './evidence-rules';
import { findSkill } from './taxonomy';

const repo = (over: Partial<RepoFact> = {}): RepoFact => ({
  ref: 'me/app',
  languages: { TypeScript: 8000, CSS: 2000 },
  topics: [],
  sizeKb: 500,
  pushedAt: new Date('2026-12-01T00:00:00Z'),
  ...over,
});

const bySkill = (items: ReturnType<typeof evidenceOf>) =>
  Object.fromEntries(items.map((item) => [item.skillId, item]));

describe('evidenceOf', () => {
  it('reads a TypeScript + CSS repository as backend and frontend work, each by its strongest share', () => {
    const found = bySkill(
      evidenceOf(repo({ languages: { TypeScript: 5000, CSS: 5000 } })),
    );

    expect(Object.keys(found).sort()).toEqual([
      'technical.backend',
      'technical.frontend',
    ]);
    // CSS is half of the bytes and speaks fully for the frontend (0.5), more than TypeScript's half-and-half (0.25).
    expect(found['technical.frontend'].text).toContain('CSS 50%');
    expect(found['technical.backend'].text).toContain('TypeScript 50%');
    expect(found['technical.frontend'].weight).toBeGreaterThan(
      found['technical.backend'].weight,
    );
  });

  it('ignores a language that is a sliver of the repository', () => {
    const found = bySkill(
      evidenceOf(repo({ languages: { Python: 9800, Shell: 200 } })),
    );

    expect(Object.keys(found)).toEqual(['technical.backend']);
  });

  it('reads topics, and counts a skill once, by its strongest sign', () => {
    const found = evidenceOf(
      repo({
        languages: { Dockerfile: 100 },
        topics: ['docker', 'github-actions', 'llm', 'raspberry-pi'],
      }),
    );
    const ids = found.map((item) => item.skillId).sort();

    expect(ids).toEqual([
      'technical.ai',
      'technical.hardware',
      'technical.infra',
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('says nothing for a repository with no language and no known topic', () => {
    expect(evidenceOf(repo({ languages: {}, topics: ['notes'] }))).toEqual([]);
    expect(evidenceOf(repo({ languages: { Markdown: 500 } }))).toEqual([]);
  });

  it('names only skills that exist in the taxonomy', () => {
    const all = evidenceOf(
      repo({
        languages: {
          TypeScript: 1,
          Rust: 1,
          'Jupyter Notebook': 1,
          Shell: 1,
          PLpgSQL: 1,
          C: 1,
          HTML: 1,
        },
        topics: [
          'react',
          'docker',
          'postgres',
          'llm',
          'security',
          'arduino',
          'architecture',
          'nestjs',
        ],
      }),
    );

    expect(all.length).toBeGreaterThan(5);

    for (const item of all) expect(findSkill(item.skillId)).toBeDefined();
  });

  it('weighs a big repository above a trace, within 0.2..1', () => {
    expect(repoWeight(1)).toBeCloseTo(0.2);
    expect(repoWeight(5)).toBeLessThan(repoWeight(5000));
    expect(repoWeight(10_000_000)).toBe(1);
    expect(repoWeight(0)).toBeCloseTo(0.2);
  });

  it('keeps the repository name out of the plain column: the ref is a digest, the name is in the (encrypted) text', () => {
    const item = evidenceOf(repo({ ref: 'me/client-secret-app' }))[0];

    expect(item.ref).toMatch(/^[0-9a-f]{16}$/);
    expect(item.ref).not.toContain('client');
    expect(item.text).toContain('me/client-secret-app');
    expect(evidenceOf(repo({ ref: 'me/client-secret-app' }))[0].ref).toBe(
      item.ref,
    );
  });

  it('gives a hash that holds while the repository stands still and changes with a new push', () => {
    const a = evidenceOf(repo())[0];
    const same = evidenceOf(repo())[0];
    const later = evidenceOf(
      repo({ pushedAt: new Date('2026-12-10T00:00:00Z') }),
    )[0];

    expect(same.hash).toBe(a.hash);
    expect(later.hash).not.toBe(a.hash);
    expect(a.observedAt).toEqual(new Date('2026-12-01T00:00:00Z'));
  });
});
