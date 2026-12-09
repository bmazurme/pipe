import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

// An article seen in a Habr feed. Kept for 30 days: long enough that a sent one is never sent again, short enough that the table stays small.
@Entity({ name: 'habr_articles' })
export class HabrArticle {
  // Habr's own article id.
  @PrimaryColumn({ type: 'int' })
  id: number;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'varchar', length: 200 })
  link: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  author: string | null;

  @Column({ type: 'jsonb' })
  tags: string[];

  @Column({ type: 'text' })
  preview: string;

  @Column({ type: 'timestamp' })
  publishedAt: Date;

  // The feeds it showed up in: `hub:<slug>`, `top`.
  @Column({ type: 'jsonb' })
  sources: string[];

  // new | sent
  @Index('IDX_habr_articles_status')
  @Column({ type: 'varchar', length: 8, default: 'new' })
  status: string;

  @Column({ type: 'timestamp' })
  firstSeenAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  sentAt: Date | null;

  @Column({ type: 'real', nullable: true })
  score: number | null;

  // The model's rating (0–10) of this article and its one-line reason; kept so a digest that is retried does not ask again. llmModel = who rated.
  @Column({ type: 'real', nullable: true })
  llmScore: number | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  llmReason: string | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  llmModel: string | null;

  // The owner's 👍 (1) / 👎 (-1) under the digest, null = no vote; the last press wins. A voted article is kept past the usual 30 days: the taste is learned from it.
  @Column({ type: 'smallint', nullable: true })
  feedback: number | null;

  @Column({ type: 'timestamp', nullable: true })
  feedbackAt: Date | null;
}
