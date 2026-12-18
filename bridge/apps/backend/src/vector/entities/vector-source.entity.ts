import { Column, Entity, PrimaryColumn } from 'typeorm';

// Where evidence comes from and how the last read of it went: one row per source (`github:<login>`). A source that failed keeps its old evidence and says why here.
@Entity({ name: 'vector_sources' })
export class VectorSource {
  @PrimaryColumn({ type: 'varchar', length: 80 })
  key: string;

  @Column({ type: 'varchar', length: 16 })
  type: string;

  @Column({ type: 'timestamp', nullable: true })
  lastSyncAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  lastOkAt: Date | null;

  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  // How many items (repositories) the last good read found.
  @Column({ type: 'int', default: 0 })
  items: number;
}
