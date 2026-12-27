import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

// A message the Income module sent to the owner's chat, so a Reply to it can be routed: a Reply to an idea is a comment on that idea, a Reply to the
// summary of a run is a new rule for the module (its context). Telegram's message ids fit an int; bigint because Telegram does not promise it.
@Entity({ name: 'income_telegram_messages' })
export class IncomeTelegramMessage {
  @PrimaryColumn({
    type: 'bigint',
    transformer: {
      to: (value: number) => value,
      from: (value: string | number) => Number(value),
    },
  })
  messageId: number;

  @Column({ type: 'varchar', length: 16 })
  kind: 'idea' | 'summary';

  @Column({ type: 'int', nullable: true })
  ideaId: number | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt: Date;
}
