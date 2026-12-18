import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

import { encryptedColumn } from '../../crypto/encrypted-column.transformer';

// The profile: one row per skill of the taxonomy that has any evidence (the others are «no data», not zero).
@Entity({ name: 'vector_skills' })
export class VectorSkill {
  @PrimaryColumn({ type: 'varchar', length: 48 })
  skillId: string;

  // 0..5. From counters alone never above 4: traces in code are not mastery.
  @Column({ type: 'smallint' })
  level: number;

  // 0..1: how much the evidence supports the level.
  @Column({ type: 'real' })
  confidence: number;

  @Column({ type: 'int' })
  evidenceCount: number;

  @Column({ type: 'timestamp', nullable: true })
  lastEvidenceAt: Date | null;

  // `counters` or `model:<name>`.
  @Column({ type: 'varchar', length: 32 })
  method: string;

  // The model's one-line reason, when it gave one.
  @Column({ type: 'text', nullable: true, transformer: encryptedColumn })
  note: string | null;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
