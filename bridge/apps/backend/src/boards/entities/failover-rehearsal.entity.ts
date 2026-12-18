import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';
import type { RehearsalData } from '../rehearsal';

// One run of the weekly rehearsal (infra/failover/rehearse.sh, via the boards-agent route). History, like the restore drill: «was it done lately»
// and «since when has it been refused» both need the earlier runs. The service keeps the newest few.
@Entity({ name: 'failover_rehearsals' })
@Index(['userId', 'ranAt'])
export class FailoverRehearsal extends BaseEntity {
  @Column({ type: 'int', unsigned: true })
  userId: number;

  @Column({ type: 'timestamp' })
  ranAt: Date;

  @Column({ type: 'jsonb' })
  data: RehearsalData;
}
