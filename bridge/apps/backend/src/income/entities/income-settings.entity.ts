import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

import type { RemoteMode } from '../income-defaults';

// The one row of the Income module's settings (one owner, no per-user copies). Created with income-defaults.ts on first use. Every value is the
// owner's to change at any time (INCOME-PLAN.md §1): the hours follow how busy he is, the minimums and the model budget follow the tests.
@Entity({ name: 'income_settings' })
export class IncomeSettings {
  @PrimaryColumn({ type: 'int' })
  id: number;

  // Off = nothing runs on a schedule (the page still works). Stage 1 has nothing scheduled yet.
  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  // Hours a week the owner can give to new work: what an idea's «first step» is sized to.
  @Column({ type: 'smallint', default: 10 })
  hoursPerWeek: number;

  // The lowest rate per hour and the lowest budget of a whole job (₽) worth showing; null = no limit.
  @Column({ type: 'int', nullable: true })
  minHourlyRate: number | null;

  @Column({ type: 'int', nullable: true })
  minProjectBudget: number | null;

  @Column({ type: 'varchar', length: 16, default: 'preferred' })
  remote: RemoteMode;

  // The models that rate and write, in order (a pool: the next one when one does not answer).
  @Column({ type: 'jsonb' })
  models: string[];

  // How many questions to the models a week at most; past it the module goes on without a model until the week ends.
  @Column({ type: 'int', default: 300 })
  weeklyLlmLimit: number;

  // The daily digest (local hour in `timezone`, how many items) and the weekday of the ideas (1 = Monday … 7).
  @Column({ type: 'smallint', default: 10 })
  digestHour: number;

  @Column({ type: 'smallint', default: 5 })
  digestSize: number;

  @Column({ type: 'smallint', default: 1 })
  ideasWeekday: number;

  // The owner's own words about himself — the pool's last member of the profile, there even when no source answers. Anonymised like any other text.
  @Column({ type: 'text', default: '' })
  profileText: string;

  // The GitHub accounts whose PUBLIC repositories can be imported as assets.
  @Column({ type: 'jsonb', default: () => `'["bmazurme"]'` })
  githubLogins: string[];

  @Column({ type: 'varchar', length: 64, default: 'Europe/Moscow' })
  timezone: string;

  // How many ideas a run asks for (3–5 by the plan).
  @Column({ type: 'smallint', default: 4 })
  ideasPerRun: number;

  // The weekly run: the local date it ran (marked before it starts, so it never runs twice a day), and how the last run of any kind went.
  @Column({ type: 'varchar', length: 10, nullable: true })
  lastIdeasDate: string | null;

  @Column({ type: 'timestamp', nullable: true })
  lastIdeasAt: Date | null;

  @Column({ type: 'text', nullable: true })
  lastIdeasStatus: string | null;

  // The local date the weekly market message went out (marked before sending).
  @Column({ type: 'varchar', length: 10, nullable: true })
  lastMarketDate: string | null;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
