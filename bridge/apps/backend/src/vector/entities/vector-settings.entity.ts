import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

// The one row of the Vector module's settings (the owner's single bridge: no per-user copies). Created with the defaults of vector-defaults.ts on first use; the settings of the later stages (a weekly cost limit, questions a day, the sprint's day) come with those stages' migrations.
@Entity({ name: 'vector_settings' })
export class VectorSettings {
  @PrimaryColumn({ type: 'int' })
  id: number;

  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  // Where Vector writes to when it is not a conversation with the owner (the weekly sprint): a group or channel the bot is in, bound with /vector_chat.
  // null = the owner's own chat. Interview questions always go to the owner's chat — their answers are read from there.
  @Column({ type: 'varchar', length: 32, nullable: true })
  chatId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  chatTitle: string | null;

  // The models that build the profile, in order (a pool: the next one is tried when one does not answer). Empty or unavailable = counters only.
  @Column({ type: 'jsonb' })
  models: string[];

  @Column({ type: 'varchar', length: 64, default: 'Europe/Moscow' })
  timezone: string;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
