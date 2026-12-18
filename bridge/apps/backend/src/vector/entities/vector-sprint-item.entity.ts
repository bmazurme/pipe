import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

import { encryptedColumn } from '../../crypto/encrypted-column.transformer';

// One thing to read or do. `source` + `ref` identify the material (never offered twice); `feedback` is the owner's 👍/👎 (it teaches the taste of the next
// sprints) and `doneAt` their ✅ (the share of done items is the measure of whether sprints help).
@Entity({ name: 'vector_sprint_items' })
export class VectorSprintItem {
  @PrimaryGeneratedColumn()
  id: number;

  @Index('IDX_vector_sprint_items_sprintId')
  @Column({ type: 'int' })
  sprintId: number;

  @Column({ type: 'smallint' })
  position: number;

  // `article` | `repo` | `practice`.
  @Column({ type: 'varchar', length: 10 })
  kind: string;

  // `habr` | `github` | `rules` (a practice item made by the module itself).
  @Column({ type: 'varchar', length: 10 })
  source: string;

  @Column({ type: 'varchar', length: 120 })
  ref: string;

  @Column({ type: 'varchar', length: 48 })
  skillId: string;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text', nullable: true })
  url: string | null;

  @Column({ type: 'smallint' })
  minutes: number;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  tags: string[];

  @Column({ type: 'varchar', length: 100, nullable: true })
  author: string | null;

  // Why this item for this owner (their level and the directions that ask for it) — about them, so encrypted.
  @Column({ type: 'text', nullable: true, transformer: encryptedColumn })
  why: string | null;

  @Column({ type: 'smallint', nullable: true })
  feedback: number | null;

  @Column({ type: 'timestamp', nullable: true })
  doneAt: Date | null;
}
