import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { encryptedColumn } from '../../crypto/encrypted-column.transformer';

// One line of a forecast run: the ranking of a direction for a horizon, with the numbers it came from, so a later run (and the backtest of stage 6) can be
// compared with it. Every row of a run has the same `runAt`. `snapshotId` is the profile the run was made from.
@Entity({ name: 'vector_forecasts' })
@Index('IDX_vector_forecasts_runAt', ['runAt'])
export class VectorForecast {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'timestamp' })
  runAt: Date;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;

  @Column({ type: 'int', nullable: true })
  snapshotId: number | null;

  @Column({ type: 'int' })
  directionsVersion: number;

  @Column({ type: 'smallint' })
  horizon: number;

  @Column({ type: 'smallint' })
  rank: number;

  @Column({ type: 'varchar', length: 32 })
  directionId: string;

  @Column({ type: 'real' })
  fit: number;

  @Column({ type: 'real' })
  coverage: number;

  @Column({ type: 'real', nullable: true })
  demand: number | null;

  @Column({ type: 'real', nullable: true })
  momentum: number | null;

  @Column({ type: 'real' })
  score: number;

  // The model's own estimate (a judgement, not a calculation); null when no model answered.
  @Column({ type: 'real', nullable: true })
  probability: number | null;

  // `rules` (numbers only) or `model:<name>` (scenario by a model).
  @Column({ type: 'varchar', length: 32 })
  method: string;

  // JSON of the scenario (assumptions, indicators, first step) and of the gaps behind the line — it is about the owner, so it is encrypted at rest.
  @Column({ type: 'text', nullable: true, transformer: encryptedColumn })
  scenario: string | null;
}
