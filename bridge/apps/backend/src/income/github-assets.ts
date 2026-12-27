// The owner's public GitHub repositories as candidate assets. Pure: the service fetches, this decides what an asset is.

export interface GithubRepo {
  name: string;
  html_url: string;
  description: string | null;
  fork: boolean;
  archived: boolean;
  private?: boolean;
  language?: string | null;
  topics?: string[];
  stargazers_count?: number;
}

export interface AssetCandidate {
  name: string;
  url: string;
  description: string;
}

// Forks are someone else's work and private ones are not read here (this is the public list); an archived repository is kept out too — it is
// not something to sell. The profile README repository (`<login>/<login>`) is a page about the owner, not a project.
export function assetsFromRepos(
  login: string,
  repos: GithubRepo[],
): AssetCandidate[] {
  return repos
    .filter(
      (repo) =>
        !repo.fork &&
        !repo.archived &&
        !repo.private &&
        repo.name.toLowerCase() !== login.toLowerCase(),
    )
    .map((repo) => {
      const facts = [
        repo.language ? `язык: ${repo.language}` : '',
        repo.topics?.length ? `темы: ${repo.topics.join(', ')}` : '',
        repo.stargazers_count ? `★ ${repo.stargazers_count}` : '',
      ].filter(Boolean);

      return {
        name: repo.name,
        url: repo.html_url,
        description: [repo.description?.trim() ?? '', facts.join('; ')]
          .filter(Boolean)
          .join(' — ')
          .slice(0, 2000),
      };
    });
}
