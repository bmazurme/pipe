import { Column, Entity } from 'typeorm';

import { BaseEntity } from '../../base.entity';

// The module's context: the owner's own rules in free text («не предлагать 1С», «интересны embedded и Fusion»). Every question to a model will carry
// them (anonymised); nothing is «remembered» outside this table and the module's other tables.
@Entity({ name: 'income_notes' })
export class IncomeNote extends BaseEntity {
  @Column({ type: 'text' })
  text: string;

  // Where it was written: the page, or (a later stage) a reply to the bot.
  @Column({ type: 'varchar', length: 16, default: 'page' })
  source: 'page' | 'telegram';
}
