import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

import { encryptedColumn } from '../../crypto/encrypted-column.transformer';

// One fact that speaks for a skill: «this repository is mostly TypeScript, pushed last month». The text is about the owner, so it is encrypted at rest.
@Entity({ name: 'vector_evidence' })
@Index(
  'IDX_vector_evidence_source_ref_skill',
  ['sourceKey', 'ref', 'skillId'],
  {
    unique: true,
  },
)
export class VectorEvidence {
  @PrimaryGeneratedColumn()
  id: number;

  @Index('IDX_vector_evidence_sourceKey')
  @Column({ type: 'varchar', length: 80 })
  sourceKey: string;

  // The thing the fact is about inside the source (`login/repo`).
  @Column({ type: 'varchar', length: 200 })
  ref: string;

  @Column({ type: 'varchar', length: 48 })
  skillId: string;

  // How strongly it speaks for the skill, 0..1 (size of the work × how much of it the skill is).
  @Column({ type: 'real' })
  weight: number;

  @Column({ type: 'text', transformer: encryptedColumn })
  text: string;

  // When the work happened (last push): older evidence counts for less.
  @Column({ type: 'timestamp' })
  observedAt: Date;

  // Of the fact itself: an unchanged set of facts is not worth another model call.
  @Column({ type: 'varchar', length: 64 })
  hash: string;
}
