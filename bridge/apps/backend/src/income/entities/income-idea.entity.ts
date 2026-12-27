import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';

export const IDEA_STATUSES = ['new', 'liked', 'disliked', 'hidden'] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];

// A startup idea a model proposed by the owner's profile (INCOME-PLAN.md §11, stage 3). Kept with the real words put back (the model saw placeholders).
// «Развить» makes the next iteration of an idea: a new row with `parentId` and `iteration` + 1, the old one stays as it was.
@Entity({ name: 'income_ideas' })
@Index('IDX_income_ideas_status', ['status'])
export class IncomeIdea extends BaseEntity {
  @Column({ type: 'varchar', length: 200 })
  title: string;

  // The problem, who has it, why the owner (what he already has), the first step sized to his hours, how to check demand within a week, a rough income.
  @Column({ type: 'text' })
  problem: string;

  @Column({ type: 'text', default: '' })
  audience: string;

  @Column({ type: 'text', default: '' })
  whyOwner: string;

  @Column({ type: 'text', default: '' })
  firstStep: string;

  @Column({ type: 'text', default: '' })
  validation: string;

  @Column({ type: 'text', default: '' })
  revenue: string;

  // The model's estimate of the hours to a first sellable version; null = it gave none.
  @Column({ type: 'int', nullable: true })
  effortHours: number | null;

  @Column({ type: 'varchar', length: 16, default: 'new' })
  status: IdeaStatus;

  // The owner's word about it (why 👎, what to change when developing it).
  @Column({ type: 'text', nullable: true })
  feedbackNote: string | null;

  @Column({ type: 'int', nullable: true })
  parentId: number | null;

  @Column({ type: 'smallint', default: 1 })
  iteration: number;

  // The model that wrote it, and why it was asked: the weekly run, the owner's button, «Развить».
  @Column({ type: 'varchar', length: 32 })
  model: string;

  @Column({ type: 'varchar', length: 16, default: 'manual' })
  trigger: 'schedule' | 'manual' | 'develop';
}
