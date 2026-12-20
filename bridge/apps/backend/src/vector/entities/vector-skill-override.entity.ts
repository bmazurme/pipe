import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

import { encryptedColumn } from '../../crypto/encrypted-column.transformer';

// The owner's own correction of one skill's level. It outranks the counters and the model on every rebuild until it is cleared.
@Entity({ name: 'vector_skill_overrides' })
export class VectorSkillOverride {
  @PrimaryColumn({ type: 'varchar', length: 48 })
  skillId: string;

  // 0..5: «I don't have it at all» is a legitimate answer.
  @Column({ type: 'smallint' })
  level: number;

  // Why the owner thinks so; what they would want to read back in a year.
  @Column({ type: 'text', nullable: true, transformer: encryptedColumn })
  note: string | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
