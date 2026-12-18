import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

import { encryptedColumn } from '../../crypto/encrypted-column.transformer';

export type QuestionStatus = 'asked' | 'answered' | 'skipped';

// One interview question that was sent to the owner's Telegram and what became of it. A template id that is here (answered or skipped) is not asked again.
@Entity({ name: 'vector_questions' })
export class VectorQuestion {
  @PrimaryGeneratedColumn()
  id: number;

  @Index('IDX_vector_questions_templateId')
  @Column({ type: 'varchar', length: 40 })
  templateId: string;

  @Column({ type: 'varchar', length: 48 })
  skillId: string;

  @Column({ type: 'varchar', length: 16 })
  dimension: string;

  @Column({ type: 'text' })
  text: string;

  @Column({ type: 'varchar', length: 10 })
  status: QuestionStatus;

  @Column({ type: 'timestamp' })
  askedAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  answeredAt: Date | null;

  // Telegram's id of the message with the question: a Reply to it is how an answer is told from other text.
  @Column({ type: 'int', nullable: true })
  telegramMessageId: number | null;

  // About the owner, so encrypted at rest.
  @Column({ type: 'text', nullable: true, transformer: encryptedColumn })
  answer: string | null;
}
