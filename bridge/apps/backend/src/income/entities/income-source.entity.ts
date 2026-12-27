import { Column, Entity, PrimaryColumn } from 'typeorm';

// The state of one outside source of the Income module (grants now, market feeds later): when it was read, when it last answered, why it did not. A
// source silent for two days is told to the owner once (alertedAt), and once more when it answers again.
@Entity({ name: 'income_sources' })
export class IncomeSource {
  @PrimaryColumn({ type: 'varchar', length: 32 })
  key: string;

  // The first read ever: a source that never answered is silent since then.
  @Column({ type: 'timestamp', nullable: true })
  firstAttemptAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  lastAttemptAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  lastOkAt: Date | null;

  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @Column({ type: 'int', default: 0 })
  items: number;

  @Column({ type: 'timestamp', nullable: true })
  alertedAt: Date | null;
}
