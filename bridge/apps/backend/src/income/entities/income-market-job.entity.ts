import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

// One posting of a job board, as the market statistics need it — never its text, title or company: the board, its id there (so it is counted once,
// the day it was first seen), the vocabulary terms it mentions and whether anyone from any country may apply. Kept 120 days.
@Entity({ name: 'income_market_jobs' })
@Index('IDX_income_market_jobs_seen', ['firstSeenAt'])
export class IncomeMarketJob {
  @PrimaryColumn({ type: 'varchar', length: 16 })
  source: string;

  @PrimaryColumn({ type: 'varchar', length: 300 })
  jobId: string;

  @Column({ type: 'timestamp' })
  firstSeenAt: Date;

  @Column({ type: 'jsonb' })
  terms: string[];

  @Column({ type: 'boolean', default: false })
  worldwide: boolean;
}
