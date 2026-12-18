import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

// One reading of one source about one direction (repositories lately, articles lately). History is kept: momentum is the change between two readings.
@Entity({ name: 'vector_signals' })
@Index('IDX_vector_signals_source_observedAt', ['source', 'observedAt'])
export class VectorSignal {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 32 })
  directionId: string;

  @Column({ type: 'varchar', length: 24 })
  source: string;

  @Column({ type: 'int' })
  value: number;

  @Column({ type: 'timestamp' })
  observedAt: Date;
}
