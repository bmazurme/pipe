import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';

export const GRANT_MARKS = ['new', 'interesting', 'hidden'] as const;
export type GrantMark = (typeof GRANT_MARKS)[number];

// A grant call as a source shows it (INCOME-PLAN.md §12: only collected and handed to the owner; he analyses and decides). One row per call of a source,
// updated on every read; `mark` is the owner's own — never touched by a read.
@Entity({ name: 'income_grants' })
@Index('IDX_income_grants_source_external', ['source', 'externalId'], {
  unique: true,
})
export class IncomeGrant extends BaseEntity {
  @Column({ type: 'varchar', length: 16 })
  source: string;

  @Column({ type: 'varchar', length: 160 })
  externalId: string;

  @Column({ type: 'varchar', length: 300 })
  title: string;

  @Column({ type: 'varchar', length: 500 })
  url: string;

  @Column({ type: 'text', default: '' })
  summary: string;

  @Column({ type: 'text', default: '' })
  status: string;

  @Column({ type: 'boolean', default: false })
  isOpen: boolean;

  @Column({ type: 'date', nullable: true })
  deadline: string | null;

  // When the source last showed it; a call that disappeared from its page stays, marked by an old date.
  @Column({ type: 'timestamp' })
  seenAt: Date;

  // When it last became open (new and open, or closed → open): what the owner is told about.
  @Column({ type: 'timestamp', nullable: true })
  openedAt: Date | null;

  @Column({ type: 'varchar', length: 16, default: 'new' })
  mark: GrantMark;

  // The reminders before the deadline already sent for an «interesting» call: 7 = a week before, 1 = the day before.
  @Column({ type: 'smallint', nullable: true })
  remindedDays: number | null;
}
