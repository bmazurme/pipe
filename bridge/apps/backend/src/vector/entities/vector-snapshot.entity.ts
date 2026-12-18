import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

export interface SnapshotSkill {
  id: string;
  level: number;
  confidence: number;
}

// A version of the profile, so that «what changed since last time» can be said and, later, a forecast checked against what happened.
@Entity({ name: 'vector_snapshots' })
export class VectorSnapshot {
  @PrimaryGeneratedColumn()
  id: number;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;

  @Column({ type: 'int' })
  taxonomyVersion: number;

  @Column({ type: 'varchar', length: 32 })
  method: string;

  @Column({ type: 'varchar', length: 64 })
  evidenceHash: string;

  @Column({ type: 'jsonb' })
  skills: SnapshotSkill[];
}
