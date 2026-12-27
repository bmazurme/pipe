import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../base.entity';

// One line of the Income module's OWN dictionary (separate from Purge, filled from scratch by the owner): every text that goes to a model has `term`
// replaced by `placeholder`, and the model's answer has it put back (income-anonymize.ts).
@Entity({ name: 'income_dictionary' })
export class IncomeDictionaryEntry extends BaseEntity {
  // The real word: a name, a login, a domain, an e-mail, a project's name. Matched without regard to case.
  @Index('IDX_income_dictionary_term', { unique: true })
  @Column({ type: 'varchar', length: 255 })
  term: string;

  @Index('IDX_income_dictionary_placeholder', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  placeholder: string;

  @Column({ type: 'boolean', default: true })
  enabled: boolean;
}
