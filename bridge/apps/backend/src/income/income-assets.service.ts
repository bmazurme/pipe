import {
  BadGatewayException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { fetchGithub } from '../common/github-dispatcher';
import {
  type AssetKind,
  type AssetStatus,
  IncomeAsset,
} from './entities/income-asset.entity';
import { type GithubRepo, assetsFromRepos } from './github-assets';
import { IncomeService } from './income.service';

const TIMEOUT_MS = 15_000;

export interface AssetInput {
  name?: string;
  kind?: AssetKind;
  url?: string | null;
  description?: string;
  status?: AssetStatus;
}

export interface ImportResult {
  login: string;
  added: number;
  known: number;
  error: string | null;
}

export type GithubFetcher = (url: string) => Promise<Response>;

// Public repositories only, no token: this is the owner's public face. fetchGithub = through the tunnel, DIRECT when it cannot be reached (the pool).
const defaultFetcher: GithubFetcher = (url) =>
  fetchGithub(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ntlstl-bridge-income',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

// The catalog of what the owner has (stage 2): by hand, or imported from the public repositories of the accounts in the settings. An import only adds
// what it does not know yet (by URL) — a description the owner rewrote stays his.
@Injectable()
export class IncomeAssetsService {
  private fetcher: GithubFetcher = defaultFetcher;

  constructor(
    @InjectRepository(IncomeAsset)
    private readonly assets: Repository<IncomeAsset>,
    private readonly income: IncomeService,
  ) {}

  /** For tests. */
  useFetcher(fetcher: GithubFetcher): void {
    this.fetcher = fetcher;
  }

  list(): Promise<IncomeAsset[]> {
    return this.assets.find({ order: { id: 'ASC' } });
  }

  async add(input: AssetInput): Promise<IncomeAsset> {
    return this.assets.save(
      this.assets.create({
        name: (input.name ?? '').trim(),
        kind: input.kind ?? 'project',
        url: input.url?.trim() || null,
        description: input.description?.trim() ?? '',
        status: input.status ?? 'active',
        source: 'manual',
      }),
    );
  }

  async update(id: number, input: AssetInput): Promise<IncomeAsset> {
    const asset = await this.assets.findOneBy({ id });

    if (!asset) throw new NotFoundException('Нет такого актива');

    return this.assets.save({
      ...asset,
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.url !== undefined ? { url: input.url?.trim() || null } : {}),
      ...(input.description !== undefined
        ? { description: input.description.trim() }
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
  }

  async remove(id: number): Promise<void> {
    const result = await this.assets.delete(id);

    if (!result.affected) throw new NotFoundException('Нет такого актива');
  }

  // Each account on its own: one that fails is reported with its reason, the others are still read.
  async importGithub(): Promise<ImportResult[]> {
    const { githubLogins } = await this.income.settings();
    const results: ImportResult[] = [];

    for (const login of githubLogins) {
      try {
        const repos = await this.publicRepos(login);
        const candidates = assetsFromRepos(login, repos);
        const known = new Set(
          (await this.assets.find({ select: { url: true } }))
            .map((asset) => asset.url)
            .filter(Boolean),
        );
        const fresh = candidates.filter((c) => !known.has(c.url));

        if (fresh.length > 0) {
          await this.assets.save(
            fresh.map((c) =>
              this.assets.create({
                name: c.name,
                kind: 'project',
                url: c.url,
                description: c.description,
                status: 'active',
                source: 'github',
              }),
            ),
          );
        }

        results.push({
          login,
          added: fresh.length,
          known: candidates.length - fresh.length,
          error: null,
        });
      } catch (error) {
        results.push({
          login,
          added: 0,
          known: 0,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return results;
  }

  private async publicRepos(login: string): Promise<GithubRepo[]> {
    const url = `https://api.github.com/users/${encodeURIComponent(login)}/repos?type=owner&sort=pushed&per_page=100`;
    let response: Response;

    try {
      response = await this.fetcher(url);
    } catch (error) {
      throw new BadGatewayException(
        `GitHub не ответил: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (response.status === 404) {
      throw new BadGatewayException(`На GitHub нет аккаунта «${login}»`);
    }

    if (response.status === 403 || response.status === 429) {
      throw new BadGatewayException(
        'GitHub ограничил частоту запросов — повторите через час',
      );
    }

    if (!response.ok) {
      throw new BadGatewayException(`GitHub ответил ${response.status}`);
    }

    const body = (await response.json()) as unknown;

    if (!Array.isArray(body)) {
      throw new BadGatewayException('GitHub вернул не список репозиториев');
    }

    return body as GithubRepo[];
  }
}
