import { Column, Entity, PrimaryColumn } from 'typeorm';

// How many questions the Income module asked the models in a week (the week of its Monday, in the owner's time zone). Every attempt counts — one to
// a model that did not answer cost a worker's time too. Compared with income_settings.weeklyLlmLimit before each question.
@Entity({ name: 'income_llm_usage' })
export class IncomeLlmUsage {
  // `YYYY-MM-DD` of the week's Monday.
  @PrimaryColumn({ type: 'varchar', length: 10 })
  week: string;

  @Column({ type: 'int', default: 0 })
  calls: number;
}
