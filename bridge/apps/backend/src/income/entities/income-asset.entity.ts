import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';

export const ASSET_KINDS = [
  'project',
  'product',
  'model',
  'service',
  'content',
  'other',
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const ASSET_STATUSES = ['active', 'idea', 'archived'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

// What the owner already has that could earn: a project, a product (Proto 450), CAD models, a service (consultations), content. Ideas and «selling your
// own» start from this list. Filled by hand or imported from the owner's public GitHub repositories; the owner's edits are never overwritten by an import.
@Entity({ name: 'income_assets' })
export class IncomeAsset extends BaseEntity {
  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'varchar', length: 16, default: 'project' })
  kind: AssetKind;

  // A link (repository, site, shop page); unique when set, so an import finds what it already brought.
  @Index('IDX_income_assets_url', { unique: true, where: '"url" IS NOT NULL' })
  @Column({ type: 'varchar', length: 500, nullable: true })
  url: string | null;

  @Column({ type: 'text', default: '' })
  description: string;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  status: AssetStatus;

  @Column({ type: 'varchar', length: 16, default: 'manual' })
  source: 'manual' | 'github';
}
