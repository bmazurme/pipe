import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

import type { HabrTopic } from '../habr-defaults';

// The one row of the Habr digest's settings (the owner's single bridge: no per-user copies). Created with the defaults of habr-defaults.ts on first use.
@Entity({ name: 'habr_settings' })
export class HabrSettings {
  @PrimaryColumn({ type: 'int' })
  id: number;

  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  // The chat the digest goes to — a group or channel the bot is in, bound with /habr_chat. null = the owner's own chat (with a hint to bind one).
  @Column({ type: 'varchar', length: 32, nullable: true })
  chatId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  chatTitle: string | null;

  @Column({ type: 'smallint', default: 9 })
  digestHour: number;

  @Column({ type: 'varchar', length: 64, default: 'Europe/Moscow' })
  timezone: string;

  @Column({ type: 'smallint', default: 5 })
  digestSize: number;

  @Column({ type: 'jsonb' })
  topics: HabrTopic[];

  @Column({ type: 'jsonb' })
  stopWords: string[];

  // The local date (YYYY-MM-DD, in `timezone`) the morning digest last went out; it is what makes «once a day» survive a restart or a change of leader.
  @Column({ type: 'varchar', length: 10, nullable: true })
  lastDigestDate: string | null;

  @Column({ type: 'timestamp', nullable: true })
  lastDigestAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  lastFetchAt: Date | null;

  // Rating by a model through the workers: on/off, the models to try in this order (a pool: the next one is asked when one does not answer), and how
  // the last attempt went (shown in /habr). Off, or no model answering = the digest is chosen by topics alone.
  @Column({ type: 'boolean', default: true })
  llmEnabled: boolean;

  @Column({ type: 'jsonb' })
  llmModels: string[];

  @Column({ type: 'text', nullable: true })
  llmStatus: string | null;

  // Why the last send failed (Telegram's own reason); cleared by the next success.
  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
