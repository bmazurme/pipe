import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

// A repository Vector proposed for a practice project, and what became of it. Nothing is created until the owner presses «Создать» (status `proposed` →
// `creating`); a press that fails leaves `failed` (the button works again) or `manual` (the owner was told the commands to run themselves).
@Entity({ name: 'vector_repo_proposals' })
export class VectorRepoProposal {
  @PrimaryGeneratedColumn()
  id: number;

  // The practice item of a sprint the proposal came from.
  @Index('IDX_vector_repo_proposals_sprintItemId')
  @Column({ type: 'int', nullable: true })
  sprintItemId: number | null;

  @Column({ type: 'varchar', length: 48 })
  skillId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'varchar', length: 200 })
  description: string;

  // `proposed` | `creating` | `created` | `failed` | `manual` | `dismissed`.
  @Column({ type: 'varchar', length: 10, default: 'proposed' })
  status: string;

  // How it was made: `api` (a token from the pool) or `manual` (the owner ran the commands).
  @Column({ type: 'varchar', length: 10, nullable: true })
  method: string | null;

  @Column({ type: 'varchar', length: 140, nullable: true })
  repoFullName: string | null;

  @Column({ type: 'text', nullable: true })
  url: string | null;

  @Column({ type: 'boolean', default: true })
  isPrivate: boolean;

  @Column({ type: 'int', nullable: true })
  labProjectId: number | null;

  @Column({ type: 'int', nullable: true })
  labRunId: number | null;

  // The last thing that went wrong, in words (never a token).
  @Column({ type: 'text', nullable: true })
  error: string | null;

  @Column({ type: 'timestamp', nullable: true })
  confirmedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
