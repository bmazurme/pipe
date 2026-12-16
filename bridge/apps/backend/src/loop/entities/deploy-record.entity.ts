import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';

export type DeployResult = 'deployed' | 'rolled_back' | 'failed';

// What the board that deploys (infra/autodeploy) reported about one release: it went out, it was rolled back, or it never came up.
// One row per (commit, result, site): a report that is sent twice (a retry after bridge itself was down) is stored once, and the same commit
// reported by two sites (the home boards and the cloud VM run the same release) is two rows.
@Entity({ name: 'deploy_records' })
@Index(['sha', 'result', 'site'], { unique: true })
export class DeployRecord extends BaseEntity {
  @Column({ type: 'varchar', length: 40 })
  sha: string;

  // The release that was running before it, when the board knew it (short or full sha).
  @Column({ type: 'varchar', length: 40, nullable: true })
  previousSha: string | null;

  @Column({ type: 'varchar', length: 16 })
  result: DeployResult;

  // Which site ran the release: the SITE_ID of the stack that was updated (`pi` for the home boards, `vm` for the cloud). Reports from before this
  // field, and boards that do not say, are `pi`: they were all the home boards.
  @Column({ type: 'varchar', length: 16, default: 'pi' })
  site: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  detail: string | null;

  // The pull requests that rolled out in it, from the commit subjects between the two releases; empty when GitHub could not be asked.
  @Column({ type: 'jsonb', default: () => "'[]'" })
  prNumbers: number[];
}
