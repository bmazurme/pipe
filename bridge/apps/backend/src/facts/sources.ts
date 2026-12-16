import { Injectable } from '@nestjs/common';

import { ChannelFactsService } from '../channels/channel-facts.service';
import { extractChannels } from '../channels/channel-facts';
import { BackupStatusService } from '../dashboard/backup-status.service';
import { DeploysService } from '../dashboard/deploys.service';
import { NodesService } from '../dashboard/nodes.service';
import { GithubApiService } from '../loop/github-api.service';
import { ClaudeCredentialsService } from '../worker/claude-credentials.service';
import type { FactContext, FactSource } from './fact-source';
import {
  type CiLabel,
  formatClaudeLimits,
  formatClusterState,
  formatRepoState,
} from './facts-text';
import {
  wantsClaudeLimits,
  wantsClusterState,
  wantsRepoState,
} from './triggers';

// The public channels a task names (YouTube, Instagram): the first source, from before there was a list of them.
@Injectable()
export class ChannelsSource implements FactSource {
  readonly id = 'channels';

  constructor(private readonly channels: ChannelFactsService) {}

  wants(task: string): boolean {
    return extractChannels(task).length > 0;
  }

  describe({ userId, task }: FactContext): Promise<string> {
    return this.channels.describeFor(userId, task);
  }
}

const OPEN_PULLS = 15;

// CI of the main branch and of the open pull requests of the repository bridge itself works with.
@Injectable()
export class RepoStateSource implements FactSource {
  readonly id = 'repo-state';

  constructor(private readonly github: GithubApiService) {}

  wants(task: string): boolean {
    return wantsRepoState(task);
  }

  async describe(): Promise<string> {
    const now = new Date();

    if (!this.github.isConfigured()) {
      return formatRepoState(
        { error: 'bridge не подключён к GitHub (нет токена или репозитория)' },
        now,
      );
    }

    // A pull request whose checks could not be read is shown as such, not left out and not guessed.
    const ci = (sha: string): Promise<CiLabel | null> =>
      this.github.ciState(sha).catch(() => null);
    const baseBranch = this.github.baseBranch();
    const [pulls, baseSha] = await Promise.all([
      this.github.listOpenPulls(OPEN_PULLS),
      this.github.getBranchSha(baseBranch).catch(() => null),
    ]);
    const [base, states] = await Promise.all([
      baseSha ? ci(baseSha) : Promise.resolve(null),
      Promise.all(pulls.map((pull) => ci(pull.headSha))),
    ]);

    return formatRepoState(
      {
        repo: this.github.repoName() ?? null,
        baseBranch,
        base,
        limit: OPEN_PULLS,
        pulls: pulls.map((pull, index) => ({
          number: pull.number,
          title: pull.title,
          draft: pull.draft,
          labels: pull.labels,
          ci: states[index],
        })),
      },
      now,
    );
  }
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// What the account's Claude tokens last reported about their plan limits, and what the last week cost on each. Never the token value.
@Injectable()
export class ClaudeLimitsSource implements FactSource {
  readonly id = 'claude-limits';

  constructor(private readonly credentials: ClaudeCredentialsService) {}

  wants(task: string): boolean {
    return wantsClaudeLimits(task);
  }

  async describe({ userId }: FactContext): Promise<string> {
    const now = new Date();
    const [tokens, usage] = await Promise.all([
      this.credentials.findAllByUser(userId),
      this.credentials.recentUsage(userId, new Date(now.getTime() - WEEK_MS)),
    ]);

    return formatClaudeLimits(
      tokens.map((token) => ({
        name: token.name,
        authFailed: token.authFailedAt !== null,
        limits: token.limits,
        week: usage.get(token.id) ?? null,
      })),
      now,
    );
  }
}

// The boards of the cluster, the last releases the deploying board reported, and the freshness of the database backup — what the dashboard shows.
@Injectable()
export class ClusterStateSource implements FactSource {
  readonly id = 'cluster-state';

  constructor(
    private readonly nodes: NodesService,
    private readonly deploys: DeploysService,
    private readonly backup: BackupStatusService,
  ) {}

  wants(task: string): boolean {
    return wantsClusterState(task);
  }

  async describe(): Promise<string> {
    const [nodes, deploys, backup] = await Promise.all([
      this.nodes.getStatus(),
      this.deploys.latest(5),
      this.backup.getStatus(),
    ]);

    return formatClusterState({ nodes, deploys, backup }, new Date());
  }
}
