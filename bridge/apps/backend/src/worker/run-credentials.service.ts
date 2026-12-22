import { Injectable, Optional } from '@nestjs/common';

import { ClaudeCredentialsService } from './claude-credentials.service';
import {
  CodexCredentialsService,
  type CodexLease,
  TURN_LEASE_MS,
} from './codex-credentials.service';
import { runsOnCodex } from './codex-models';
import { ClaimedProviderDto } from './dto/provider-credential-response.dto';
import { CLAUDE_JOB_MODELS, JobModel } from './entities/job.entity';
import { ProviderCredentialsService } from './provider-credentials.service';
import { WorkersService } from './workers.service';

export interface RunCredentials {
  claudeToken: string | null;
  // The stored Claude token the run actually uses (null for a non-Claude model or when none resolved).
  claudeCredentialId: number | null;
  provider: ClaimedProviderDto | null;
  // A Codex run's leased ChatGPT sign-in; null for any other model, or when every sign-in is busy (the caller then puts the work back in the queue).
  codex: CodexLease | null;
}

// The one place that decides which secrets a claimed unit of work (a Worker job or a Chat turn) runs with: the
// credential the job picked, else the one in the worker's settings, else the account's first.
@Injectable()
export class RunCredentialsService {
  constructor(
    private readonly claudeCredentials: ClaudeCredentialsService,
    private readonly providerCredentials: ProviderCredentialsService,
    private readonly workers: WorkersService,
    @Optional() private readonly codexCredentials?: CodexCredentialsService,
  ) {}

  async resolve(
    userId: number,
    workerId: number | undefined,
    model: string,
    picks: {
      claudeCredentialId?: number | null;
      providerCredentialId?: number | null;
    } = {},
    // For a Codex run: what holds the lease («job 12») and for how long.
    codexLease?: { holder: string; ttlMs: number },
  ): Promise<RunCredentials> {
    const resolved = CLAUDE_JOB_MODELS.includes(model as JobModel)
      ? await this.claudeCredentials.resolveForRun(
          userId,
          picks.claudeCredentialId ?? null,
          workerId === undefined
            ? null
            : await this.workers.claudeCredentialIdOf(workerId),
        )
      : null;

    return {
      claudeToken: resolved?.token ?? null,
      claudeCredentialId: resolved?.id ?? null,
      provider: await this.providerCredentials.resolveForJob(
        userId,
        model,
        picks.providerCredentialId ?? null,
      ),
      codex:
        runsOnCodex(model) && this.codexCredentials
          ? await this.codexCredentials.acquire(
              userId,
              codexLease?.holder ?? 'run',
              codexLease?.ttlMs ?? TURN_LEASE_MS,
            )
          : null,
    };
  }
}
