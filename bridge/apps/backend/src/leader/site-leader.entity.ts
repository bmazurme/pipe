import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

export const SITE_LEADER_ID = 1;

// R8: the term this database was last the leader for — one row. `promote` writes epoch+1 and the new site here and in the TXT record
// `_leader.ntlstl.dev`; a backend compares the record with its own row (see LeaderService).
@Entity({ name: 'site_leader' })
export class SiteLeader {
  @PrimaryColumn({ type: 'int', unsigned: true })
  id: number;

  @Column({ type: 'int', default: 1 })
  epoch: number;

  @Column({ type: 'varchar', length: 16 })
  site: string;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
