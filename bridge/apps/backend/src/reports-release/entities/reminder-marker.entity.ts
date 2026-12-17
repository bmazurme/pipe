import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';

// «When was this said last» for the periodic reminders that must survive a restart and a move to another site (a deploy every few days would
// otherwise keep a quarterly reminder from ever coming due). One row per kind of reminder, e.g. `reports-release-key:backup`.
@Entity({ name: 'reminder_markers' })
export class ReminderMarker extends BaseEntity {
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 100 })
  key: string;

  @Column({ type: 'timestamp' })
  at: Date;
}
