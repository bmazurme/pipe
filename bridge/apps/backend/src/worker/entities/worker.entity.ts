import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../base.entity';
import { encryptedColumn } from '../../crypto/encrypted-column.transformer';
import { User } from '../../users/entities/user.entity';
import type { ClaudeLimits } from '../claude-limits';
import type { WorkerCapability, WorkerVpnSource } from '../capabilities';
import { JobModel } from './job.entity';

// A worker process the owner added in the UI. It joins with a one-time enrollment code (no secret in its
// environment) and from then on authenticates with its own key, scoped to worker routes only. Everything about
// how it behaves — whether it takes work, which models, timeouts, proxy — is set here and fetched by the worker.
@Entity({ name: 'workers' })
@Index(['userId', 'name'], { unique: true })
export class Worker extends BaseEntity {
  @Index()
  @Column({ type: 'int', unsigned: true })
  userId: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  // false = paused: it stays connected but is not given work.
  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  // SHA-256 of the worker's key; null until the enrollment code has been used. The key itself exists only on the worker.
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 255, nullable: true })
  keyHash: string | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  keyPrefix: string | null;

  // SHA-256 of the pending one-time enrollment code and when it stops working.
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 255, nullable: true })
  enrollCodeHash: string | null;

  @Column({ type: 'timestamp', nullable: true })
  enrollExpiresAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  lastSeenAt: Date | null;

  // Self-reported by the worker at enrollment (informational).
  @Column({ type: 'varchar', length: 255, nullable: true })
  hostname: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  version: string | null;

  // Which models this worker may run; null = all of them.
  @Column({ type: 'simple-array', nullable: true })
  models: JobModel[] | null;

  @Column({ type: 'smallint', default: 10 })
  pollIntervalSec: number;

  // Wall-clock limit for one job on this worker.
  @Column({ type: 'int', default: 1800 })
  jobTimeoutSec: number;

  // HTTP proxy this worker uses to reach AI providers (geo-blocked hosts); null = direct.
  @Column({ type: 'varchar', length: 500, nullable: true })
  proxyUrl: string | null;

  // Whether it also answers Chat turns.
  @Column({ type: 'boolean', default: true })
  chatEnabled: boolean;

  // Whether it takes jobs (Worker, Improve, Lab, Loop…). Off = «chat only»: a small machine next to the leader (the cloud VM, 512 MB for the
  // worker) answers chat turns but leaves `npm install` + tests to workers that have the memory for them.
  @Column({ type: 'boolean', default: true })
  jobsEnabled: boolean;

  // The stored Claude token this worker runs jobs and chat turns with when a job picked none; null = the account's
  // first one. ON DELETE SET NULL in the migration, like jobs.claudeCredentialId.
  @Column({ type: 'int', unsigned: true, nullable: true })
  claudeCredentialId: number | null;

  // What this worker can do besides running a model (see capabilities.ts); null/empty = nothing special. A job that requires a
  // capability is only given to a worker that has it.
  @Column({ type: 'simple-array', nullable: true })
  capabilities: WorkerCapability[] | null;

  // The vless:// Reality link of this worker's own VPN tunnel (the worker runs Xray with it), encrypted at rest. It is a
  // secret: only the worker itself ever receives it back; the owner's views get a host:port summary.
  @Column({ type: 'text', nullable: true, transformer: encryptedColumn })
  vpnLink: string | null;

  // Where the tunnel's link comes from (capabilities.ts): the VPN page's active connection (the default), this worker's own vpnLink, a
  // chosen connection, or none.
  @Column({ type: 'varchar', length: 16, default: 'active' })
  vpnSource: WorkerVpnSource;

  // The VPN page connection for vpnSource 'connection'; ON DELETE SET NULL in the migration, which leaves the worker without a tunnel.
  @Column({ type: 'int', nullable: true })
  vpnConnectionId: number | null;

  // How often (minutes) this worker probes the Claude plan limits when idle, so the numbers on its card do not go stale
  // between runs; 0 = only when the owner presses "refresh". A probe is one tiny call (~4k tokens), not free.
  @Column({ type: 'smallint', default: 0 })
  limitsRefreshMin: number;

  // The owner pressed "refresh limits": the worker sees it on its next settings fetch and probes once.
  @Column({ type: 'timestamp', nullable: true })
  limitsRefreshRequestedAt: Date | null;

  // The Claude plan limits last reported by a run on this worker (claude-limits.ts).
  @Column({ type: 'jsonb', nullable: true })
  claudeLimits: ClaudeLimits | null;
}
