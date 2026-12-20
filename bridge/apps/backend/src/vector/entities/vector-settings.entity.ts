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

  // The GitHub accounts whose public repositories are read for the profile (pool: several accounts, each read on its own).
  @Column({ type: 'jsonb', default: () => `'[]'` })
  githubLogins: string[];

  // Every repository Vector creates is private unless the owner says otherwise for that one repository at creation (stage 5 reads this; there is no
  // switch that makes new repositories public by default).
  @Column({ type: 'boolean', default: true })
  newReposPrivate: boolean;

  // The interview: how many questions a day at most, and the local hours (in `timezone`) between which they may come. 0 a day = no interview.
  @Column({ type: 'smallint', default: 2 })
  questionsPerDay: number;

  @Column({ type: 'smallint', default: 10 })
  questionFromHour: number;

  @Column({ type: 'smallint', default: 20 })
  questionToHour: number;

  // Whether a model may READ the owner's answers (they name clients, deals, money). Off by default: with it off the answers count by their length and figures only.
  @Column({ type: 'boolean', default: false })
  answersToModel: boolean;

  // Whether a model may refine the counters' levels. What it sees is aggregated (languages, topics, counts), never a repository's name or description.
  @Column({ type: 'boolean', default: true })
  llmEnabled: boolean;

  // The last time the sources were read (all of them): once a day, kept in the database so a restart or a change of leader neither repeats nor loses a read.
  @Column({ type: 'timestamp', nullable: true })
  lastSyncAt: Date | null;

  // The last reading of the demand sources (weekly) and the last forecast (monthly) — in the database for the same reason as `lastSyncAt`.
  @Column({ type: 'timestamp', nullable: true })
  lastSignalsAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  lastForecastAt: Date | null;

  // The weekly sprint: on/off, the weekday (1 = Monday … 7), the local hour it goes out and how many items it has (the last one is always practice).
  @Column({ type: 'boolean', default: true })
  sprintEnabled: boolean;

  @Column({ type: 'smallint', default: 1 })
  sprintWeekday: number;

  @Column({ type: 'smallint', default: 9 })
  sprintHour: number;

  @Column({ type: 'smallint', default: 4 })
  sprintItems: number;

  // The directions the owner marked as interesting (asked once, with buttons, after the first forecast) and when they were asked.
  @Column({ type: 'jsonb', default: () => `'[]'` })
  interests: string[];

  @Column({ type: 'timestamp', nullable: true })
  interestsAskedAt: Date | null;

  // The quarter (`2027-Q1`) whose backtest report was already sent.
  @Column({ type: 'varchar', length: 8, nullable: true })
  lastBacktestQuarter: string | null;

  @Column({ type: 'varchar', length: 64, default: 'Europe/Moscow' })
  timezone: string;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt: Date;
}
