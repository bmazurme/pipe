import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';

import { NotifyService } from '../telegram/notify.service';
import { isDeadSignIn, parseCodexAuth } from './codex-auth';
import { CodexCredential } from './entities/codex-credential.entity';

/** What a claimed run gets: the sign-in to put where the Codex CLI reads it, and the token that ends the lease. */
export interface CodexLease {
  credentialId: number;
  leaseToken: string;
  authJson: string;
}

// A job may run for hours (its own time limit plus «+30 мин» extensions); a lease outlives the longest run by a margin, and a worker that died lets it
// lapse instead of holding the sign-in forever.
export const JOB_LEASE_MS = 6 * 60 * 60_000;
export const TURN_LEASE_MS = 30 * 60_000;

// SQL (a condition over codex_credentials, the account's id as `$n`): a sign-in that may be leased now.
export function freeCodexSql(userParam: string): string {
  return `SELECT 1 FROM codex_credentials cc WHERE cc."userId" = ${userParam} AND cc."authFailedAt" IS NULL AND (cc."leaseUntil" IS NULL OR cc."leaseUntil" < now())`;
}

// The Codex sign-ins of an account and their leases. Pool: any free, healthy sign-in serves a run; none free = the run waits in the queue (the claim
// does not hand it out), it is not failed.
@Injectable()
export class CodexCredentialsService {
  private readonly logger = new Logger(CodexCredentialsService.name);

  constructor(
    @InjectRepository(CodexCredential)
    private readonly credentials: Repository<CodexCredential>,
    @Optional() private readonly notifier?: NotifyService,
  ) {}

  findAllByUser(userId: number): Promise<CodexCredential[]> {
    return this.credentials.find({
      where: { userId },
      order: { createdAt: 'ASC' },
    });
  }

  /** Whether the account has a sign-in that is not dead (busy is fine: a run waits for it). */
  async hasUsable(userId: number): Promise<boolean> {
    return (
      (await this.credentials.count({
        where: { userId, authFailedAt: IsNull() },
      })) > 0
    );
  }

  async create(
    userId: number,
    name: string,
    authJson: string,
  ): Promise<CodexCredential> {
    const parsed = parseCodexAuth(authJson);

    if (!parsed.ok) throw new BadRequestException(parsed.reason);

    return this.credentials.save(
      this.credentials.create({
        userId,
        name,
        authJson: JSON.stringify(parsed.json),
        accountEmail: parsed.summary.email,
        plan: parsed.summary.plan,
        leaseToken: null,
        leaseUntil: null,
        leaseHolder: null,
        lastUsedAt: null,
        authFailedAt: null,
        authFailedReason: null,
      }),
    );
  }

  /** A new sign-in for the same entry (after the old one died): the failure mark and any lease go. */
  async replace(
    id: number,
    userId: number,
    authJson: string,
  ): Promise<CodexCredential> {
    const credential = await this.credentials.findOne({
      where: { id, userId },
    });

    if (!credential) throw new NotFoundException('Codex sign-in not found');

    const parsed = parseCodexAuth(authJson);

    if (!parsed.ok) throw new BadRequestException(parsed.reason);

    Object.assign(credential, {
      authJson: JSON.stringify(parsed.json),
      accountEmail: parsed.summary.email,
      plan: parsed.summary.plan,
      leaseToken: null,
      leaseUntil: null,
      leaseHolder: null,
      authFailedAt: null,
      authFailedReason: null,
    });

    return this.credentials.save(credential);
  }

  async remove(id: number, userId: number): Promise<void> {
    const result = await this.credentials.delete({ id, userId });

    if (!result.affected)
      throw new NotFoundException('Codex sign-in not found');
  }

  /** Takes a free, healthy sign-in for one run, atomically (two claims never get the same one). null = none free right now. */
  async acquire(
    userId: number,
    holder: string,
    ttlMs: number,
  ): Promise<CodexLease | null> {
    const token = randomBytes(24).toString('hex');
    const [rows]: [{ id: number }[], number] = await this.credentials.query(
      `UPDATE codex_credentials SET "leaseToken" = $1, "leaseUntil" = now() + ($2 || ' milliseconds')::interval, "leaseHolder" = $3,
         "lastUsedAt" = now(), "updatedAt" = now()
       WHERE id = (
         SELECT cc.id FROM codex_credentials cc WHERE cc."userId" = $4 AND cc."authFailedAt" IS NULL
           AND (cc."leaseUntil" IS NULL OR cc."leaseUntil" < now())
         ORDER BY cc."lastUsedAt" ASC NULLS FIRST, cc.id ASC LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       RETURNING id`,
      [token, String(ttlMs), holder.slice(0, 64), userId],
    );
    const id = rows[0]?.id;

    if (id === undefined) return null;

    // Read through the repository so the encrypted column is decrypted.
    const credential = await this.credentials.findOneByOrFail({ id });

    return {
      credentialId: id,
      leaseToken: token,
      authJson: credential.authJson,
    };
  }

  /**
   * The end of a run: the lease goes, the sign-in the CLI may have refreshed replaces the stored one, and a sign-in the CLI could not use is marked
   * (and the owner told) so it is not leased again. A wrong or expired lease token changes nothing — a late worker must not overwrite a newer sign-in.
   */
  async release(
    userId: number,
    id: number,
    leaseToken: string,
    result: { authJson?: string | null; failure?: string | null },
  ): Promise<{ released: boolean }> {
    const credential = await this.credentials.findOne({
      where: { id, userId },
    });

    if (!credential || credential.leaseToken !== leaseToken) {
      return { released: false };
    }

    if (result.authJson) {
      const parsed = parseCodexAuth(result.authJson);

      if (parsed.ok) {
        credential.authJson = JSON.stringify(parsed.json);
        credential.accountEmail =
          parsed.summary.email ?? credential.accountEmail;
        credential.plan = parsed.summary.plan ?? credential.plan;
      } else {
        this.logger.warn(
          `Codex sign-in ${id}: the worker returned an unusable auth.json (${parsed.reason}) — the stored one is kept`,
        );
      }
    }

    const failure = result.failure?.trim() ?? '';

    if (failure && isDeadSignIn(failure)) {
      credential.authFailedAt = new Date();
      credential.authFailedReason = failure.slice(0, 300);
      await this.notifier
        ?.send(
          `Вход Codex «${credential.name}» больше не работает: ${failure.slice(0, 200)}. Задачи Codex на нём не запускаются — войдите заново (codex login) и загрузите auth.json на странице Worker.`,
        )
        .catch(() => false);
    }

    credential.leaseToken = null;
    credential.leaseUntil = null;
    credential.leaseHolder = null;
    await this.credentials.save(credential);

    return { released: true };
  }
}
