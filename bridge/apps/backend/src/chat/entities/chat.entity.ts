import { Column, Entity, Index } from 'typeorm';

import { encryptedColumn } from '../../crypto/encrypted-column.transformer';
import { BaseEntity } from '../../base.entity';

// Same six values as worker/entities/job.entity.ts's JobModel — kept as a
// separate enum rather than shared, since chat and jobs are independent
// concepts that only happen to offer the same model choices today.
export enum ChatModel {
  Sonnet = 'sonnet',
  Opus = 'opus',
  Haiku = 'haiku',
  Gpt = 'gpt',
  Deepseek = 'deepseek',
  Qwen = 'qwen',
  // Any other OpenAI-compatible server: the stored key the chat points at (providerCredentialId) says which.
  Custom = 'custom',
  // OpenAI's Codex CLI on the owner's ChatGPT plan (see JobModel.Codex).
  Codex = 'codex',
}

@Entity({ name: 'chats' })
@Index(['userId'])
export class Chat extends BaseEntity {
  @Column({ type: 'int', unsigned: true, nullable: false })
  userId: number;

  @Column({ type: 'enum', enum: ChatModel })
  model: ChatModel;

  // The stored API key of a 'custom' chat (null for every other model); ON DELETE SET NULL in the migration, which leaves the chat
  // unable to answer until another is chosen.
  @Column({ type: 'int', nullable: true })
  providerCredentialId: number | null;

  // Left null and derived client-side from the first message by default —
  // never auto-generated server-side (would need its own model call).
  @Column({ type: 'varchar', length: 255, nullable: true })
  title: string | null;

  // Snapshot of the saved Context attached when the chat was created (later edits or
  // deletion of the Context do not touch it). The text is only ever handed to the
  // worker when it claims a turn; human-facing routes see the name.
  @Column({ type: 'varchar', length: 255, nullable: true })
  contextName: string | null;

  @Column({ type: 'text', nullable: true, transformer: encryptedColumn })
  contextText: string | null;

  // What the chat is for when it is not a conversation ('router': the task-size classifier). Such a turn runs without tools.
  @Column({ type: 'varchar', length: 32, nullable: true })
  purpose: string | null;

  // The chain of spare models, in order: when a turn fails because the chat's model's provider refused or ran out (a limit, no credit, a rejected
  // key), the same question is asked of the next one — for that turn only; the chat's own model stays. Null/empty = no fallback.
  @Column({ type: 'varchar', length: 16, array: true, nullable: true })
  fallbackModels: ChatModel[] | null;

  // A worker capability this chat needs (WorkerCapability, e.g. 'fusion'): only a worker that has it may claim a turn (worker-eligibility.ts's
  // claimCapabilityChatSql), the same rule a Worker job's requiredCapability already follows. Null = any worker.
  @Column({ type: 'varchar', length: 32, nullable: true })
  requiredCapability: string | null;
}
