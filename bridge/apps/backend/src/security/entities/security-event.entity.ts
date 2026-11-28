import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';
import type { SecurityKind, SecuritySeverity } from '../security-rules';

// S10: one row per thing worth knowing about who got in, which keys exist and were used, and which dangerous actions were taken. Kept apart
// from app_logs on purpose: those are pruned after a month and mix everything; this is the owner's trail, kept a year, never a request log — no
// bodies, no tokens, no secret values (the service redacts what it is given).
@Entity({ name: 'security_events' })
@Index('IDX_security_events_createdAt', ['createdAt'])
@Index('IDX_security_events_kind_createdAt', ['kind', 'createdAt'])
export class SecurityEvent extends BaseEntity {
  // The account concerned; null for something that never got to an account (a refused sign-in, a key that does not exist).
  @Column({ type: 'int', unsigned: true, nullable: true })
  userId: number | null;

  @Column({ type: 'varchar', length: 32 })
  kind: SecurityKind;

  @Column({ type: 'varchar', length: 8 })
  severity: SecuritySeverity;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  userAgent: string | null;

  // What it was about, in a few words: a key's name, the action's route, a provider — never a value.
  @Column({ type: 'varchar', length: 160, nullable: true })
  subject: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  detail: string | null;

  // The owner was told at once (Telegram).
  @Column({ type: 'boolean', default: false })
  notified: boolean;
}
