import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { LeaderOnly } from '../leader/leader-only.decorator';
import { GithubApiService } from '../loop/github-api.service';
import { ImproveSettings } from './entities/improve-settings.entity';
import {
  FAILURE_ISSUE_LABEL,
  failureIssueBody,
  failureIssueTitle,
  pickCausesToFile,
} from './failure-issues';
import { ImproveQualityService } from './improve-quality.service';

const EVERY_MS = 6 * 60 * 60_000;
const PERIOD_DAYS = 7;
// However many causes repeat, one pass files at most this many (a bad day must not bury the issue list).
const MAX_PER_PASS = 2;
const OPEN_ISSUES_TO_READ = 100;

// For the owners who switched it on (Improve → Settings): a cause of failures that repeated three times in a week and has no open issue gets one, with
// what repeats, how often, examples and what to do. The issue has no `loop` label — Improve never takes it as a task, a person reads it.
@Injectable()
export class ImproveFailureIssuesService {
  private readonly logger = new Logger(ImproveFailureIssuesService.name);
  private running = false;

  constructor(
    @InjectRepository(ImproveSettings)
    private readonly settings: Repository<ImproveSettings>,
    private readonly quality: ImproveQualityService,
    private readonly github: GithubApiService,
  ) {}

  @Interval(EVERY_MS)
  @LeaderOnly()
  async sweep(now = new Date()): Promise<number> {
    if (this.running || !this.github.isReady()) return 0;

    this.running = true;

    try {
      const owners = await this.settings.find({
        where: { autoFileFailureIssues: true },
      });
      let filed = 0;

      for (const owner of owners) {
        try {
          filed += await this.fileFor(owner, now);
        } catch (error) {
          // One owner's failure (GitHub refused, a label missing) does not stop the others, and the next pass tries again.
          this.logger.warn(
            `Failure issues for user ${owner.userId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      return filed;
    } finally {
      this.running = false;
    }
  }

  private async fileFor(owner: ImproveSettings, now: Date): Promise<number> {
    const failures = await this.quality.failures(owner.userId, PERIOD_DAYS);
    const filedAt = { ...(owner.failureIssuesFiledAt ?? {}) };
    const probe = pickCausesToFile({
      failures,
      filedAt,
      openTitles: new Set(),
      now,
    });

    // Nothing repeats: GitHub is not asked at all.
    if (probe.length === 0) return 0;

    const openTitles = new Set(
      (await this.github.listOpenIssues('', OPEN_ISSUES_TO_READ)).map(
        (issue) => issue.title,
      ),
    );
    const picked = pickCausesToFile({
      failures,
      filedAt,
      openTitles,
      now,
    }).slice(0, MAX_PER_PASS);
    let filed = 0;

    for (const entry of picked) {
      await this.github.createIssue({
        title: failureIssueTitle(entry),
        body: failureIssueBody(entry, failures),
        labels: [FAILURE_ISSUE_LABEL],
      });
      // Recorded after each issue: one that went through is never filed twice, even if the next one fails.
      filedAt[entry.category] = now.toISOString();
      await this.settings.update(
        { userId: owner.userId },
        { failureIssuesFiledAt: { ...filedAt } },
      );
      filed += 1;
    }

    return filed;
  }
}
