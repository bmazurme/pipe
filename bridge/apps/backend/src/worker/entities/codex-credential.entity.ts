import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../base.entity';
import { encryptedColumn } from '../../crypto/encrypted-column.transformer';
import { User } from '../../users/entities/user.entity';

// A ChatGPT sign-in for the Codex CLI (the `auth.json` that `codex login` writes), so a worker can run Codex on the owner's ChatGPT plan instead of a paid
// API key. Unlike a Claude token it is not a static secret: Codex refreshes it and its refresh token is single-use — two runs refreshing the same copy
// break the sign-in («refresh token was already used»). So a sign-in is LEASED to one run at a time (leaseToken/leaseUntil) and the worker hands the
// possibly refreshed file back when the run ends (CodexCredentialsService.release). Several sign-ins (accounts) make a pool: a run takes any free one.
@Entity({ name: 'codex_credentials' })
export class CodexCredential extends BaseEntity {
  @Index()
  @Column({ type: 'int', unsigned: true })
  userId: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  // Human label ("личный ChatGPT Plus").
  @Column({ type: 'varchar', length: 255 })
  name: string;

  // The whole auth.json, encrypted at rest (AES-256-GCM) — it is the account's password in effect.
  @Column({ type: 'text', transformer: encryptedColumn })
  authJson: string;

  // The e-mail and plan read from the sign-in's id_token, for the listing only (never trusted for anything).
  @Column({ type: 'varchar', length: 255, nullable: true })
  accountEmail: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  plan: string | null;

  // The run holding it now: a random token the worker proves itself with on release, and until when the lease holds (a worker that died
  // simply lets it lapse). Null = free.
  @Column({ type: 'varchar', length: 64, nullable: true })
  leaseToken: string | null;

  @Column({ type: 'timestamp', nullable: true })
  leaseUntil: Date | null;

  // What holds it: «job 12», «chat turn 34».
  @Column({ type: 'varchar', length: 64, nullable: true })
  leaseHolder: string | null;

  @Column({ type: 'timestamp', nullable: true })
  lastUsedAt: Date | null;

  // Set when a run could not use it (the sign-in was refreshed elsewhere, expired, or revoked): such a sign-in is not leased again until it is
  // replaced — every run on it would fail the same way. Cleared by a new upload.
  @Column({ type: 'timestamp', nullable: true })
  authFailedAt: Date | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  authFailedReason: string | null;
}
