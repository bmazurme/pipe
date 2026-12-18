import {
  isValidRepoName,
  repoDescription,
  repoNameFor,
  slugOf,
} from './repo-names';

describe('repo names', () => {
  it('makes a name from the skill and the month', () => {
    expect(
      repoNameFor('technical.backend', new Date('2026-12-21T09:00:00Z')),
    ).toBe('vector-backend-2612');
    expect(
      repoNameFor('sales.b2b-negotiation', new Date('2027-01-02T00:00:00Z')),
    ).toBe('vector-b2b-negotiation-2701');
  });

  it('falls back to a plain name for a skill that has no letters', () => {
    expect(repoNameFor('???', new Date('2026-12-21T09:00:00Z'))).toBe(
      'vector-practice-2612',
    );
  });

  it('every name it makes is one GitHub and the command line accept', () => {
    for (const id of [
      'technical.backend',
      'a.b c',
      'Технический.python',
      'x',
    ]) {
      expect(isValidRepoName(repoNameFor(id, new Date()))).toBe(true);
    }
  });

  it('slugs are lowercase, hyphenated and bounded', () => {
    expect(slugOf('technical.Data Science / ML')).toBe('data-science-ml');
    expect(slugOf(`technical.${'a'.repeat(80)}`).length).toBe(40);
  });

  it('refuses names that could be read as an option, a path, or that GitHub rewrites', () => {
    for (const bad of [
      '',
      '-rf',
      '--private',
      '.hidden',
      'a b',
      'a/b',
      'a..b',
      'repo.git',
      'REPO.GIT',
      'repo.',
      'a'.repeat(101),
      'имя',
    ])
      expect(isValidRepoName(bad)).toBe(false);

    for (const good of [
      'vector-backend-2612',
      'a',
      'My_Repo.v2',
      'x'.repeat(100),
    ])
      expect(isValidRepoName(good)).toBe(true);
  });

  it('describes the project by the skill, in one bounded line', () => {
    expect(repoDescription('technical.backend')).toMatch(
      /^Практический проект: /,
    );
    expect(repoDescription('unknown.skill').length).toBeLessThanOrEqual(200);
  });
});
