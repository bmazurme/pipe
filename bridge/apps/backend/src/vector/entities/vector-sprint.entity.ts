import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

// One weekly sprint: a short list of reading and practice for the skills the forecast says are worth closing. One per ISO week (`weekKey`), so a restart or a
// change of leader never sends two.
@Entity({ name: 'vector_sprints' })
export class VectorSprint {
  @PrimaryGeneratedColumn()
  id: number;

  @Index('IDX_vector_sprints_weekKey', { unique: true })
  @Column({ type: 'varchar', length: 10 })
  weekKey: string;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  sentAt: Date | null;

  // When the Sunday summary of this sprint went out.
  @Column({ type: 'timestamp', nullable: true })
  summarySentAt: Date | null;

  // The skills the sprint is about, most valuable first.
  @Column({ type: 'jsonb' })
  targets: string[];
}
