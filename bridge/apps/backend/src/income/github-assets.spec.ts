import { assetsFromRepos } from './github-assets';

const repo = (over: Record<string, unknown> = {}) => ({
  name: 'pipe',
  html_url: 'https://github.com/bmazurme/pipe',
  description: 'Parcel pipeline',
  fork: false,
  archived: false,
  language: 'TypeScript',
  topics: ['llm', 'nestjs'],
  stargazers_count: 3,
  ...over,
});

describe('assetsFromRepos', () => {
  it('keeps own public repositories, with language, topics and stars in the description', () => {
    expect(assetsFromRepos('bmazurme', [repo()])).toEqual([
      {
        name: 'pipe',
        url: 'https://github.com/bmazurme/pipe',
        description:
          'Parcel pipeline — язык: TypeScript; темы: llm, nestjs; ★ 3',
      },
    ]);
  });

  it('drops forks, archived and private repositories and the profile README repository', () => {
    expect(
      assetsFromRepos('bmazurme', [
        repo({ name: 'fork', fork: true }),
        repo({ name: 'old', archived: true }),
        repo({ name: 'secret', private: true }),
        repo({ name: 'BMAZURME' }),
      ]),
    ).toEqual([]);
  });

  it('copes with a repository without a description, language or topics', () => {
    expect(
      assetsFromRepos('x', [
        repo({
          description: null,
          language: null,
          topics: [],
          stargazers_count: 0,
        }),
      ])[0].description,
    ).toBe('');
  });
});
