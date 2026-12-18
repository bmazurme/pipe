import { createHash } from 'node:crypto';

import { findSkill } from './taxonomy';

// What a public repository says about the owner's technical skills, by plain rules (no model): the languages it is written in and its topics. This is
// also the fallback of the whole profile — with no model answering, these counters are the profile. Rules name taxonomy ids; the spec checks they exist.

export interface RepoFact {
  /** `login/repo`. */
  ref: string;
  /** Bytes per language, as GitHub counts them. */
  languages: Record<string, number>;
  topics: string[];
  sizeKb: number;
  pushedAt: Date;
}

export interface EvidenceItem {
  ref: string;
  skillId: string;
  weight: number;
  text: string;
  observedAt: Date;
  hash: string;
}

type Affinity = Record<string, number>;

const LANGUAGE_RULES: Record<string, Affinity> = {
  TypeScript: { 'technical.backend': 0.5, 'technical.frontend': 0.5 },
  JavaScript: { 'technical.backend': 0.5, 'technical.frontend': 0.5 },
  HTML: { 'technical.frontend': 1 },
  CSS: { 'technical.frontend': 1 },
  SCSS: { 'technical.frontend': 1 },
  Vue: { 'technical.frontend': 1 },
  Svelte: { 'technical.frontend': 1 },
  Python: { 'technical.backend': 0.8 },
  Go: { 'technical.backend': 0.8 },
  Java: { 'technical.backend': 0.8 },
  Kotlin: { 'technical.backend': 0.8 },
  'C#': { 'technical.backend': 0.8 },
  PHP: { 'technical.backend': 0.8 },
  Ruby: { 'technical.backend': 0.8 },
  Elixir: { 'technical.backend': 0.8 },
  Rust: { 'technical.backend': 0.5, 'technical.hardware': 0.3 },
  Shell: { 'technical.infra': 1 },
  Dockerfile: { 'technical.infra': 1 },
  HCL: { 'technical.infra': 1 },
  Nix: { 'technical.infra': 1 },
  Makefile: { 'technical.infra': 0.6 },
  PLpgSQL: { 'technical.data': 1 },
  SQL: { 'technical.data': 1 },
  TSQL: { 'technical.data': 1 },
  R: { 'technical.data': 1 },
  'Jupyter Notebook': { 'technical.data': 0.6, 'technical.ai': 0.6 },
  C: { 'technical.hardware': 0.8 },
  'C++': { 'technical.hardware': 0.8 },
  Arduino: { 'technical.hardware': 1 },
  Assembly: { 'technical.hardware': 0.8 },
  Verilog: { 'technical.hardware': 1 },
  VHDL: { 'technical.hardware': 1 },
};

// A topic counts when it contains one of these words; a topic can speak for one skill only once.
const TOPIC_RULES: Array<[RegExp, Affinity]> = [
  [
    /react|vue|angular|svelte|frontend|css|webpack|vite/,
    { 'technical.frontend': 0.7 },
  ],
  [
    /docker|kubernetes|k8s|devops|terraform|ansible|ci-cd|github-actions|swarm|nginx|monitoring/,
    { 'technical.infra': 0.7 },
  ],
  [
    /postgres|mysql|sql|database|etl|analytics|clickhouse|redis/,
    { 'technical.data': 0.7 },
  ],
  [
    /llm|gpt|openai|machine-learning|deep-learning|\bai\b|rag|langchain|pytorch|tensorflow|nlp/,
    { 'technical.ai': 0.8 },
  ],
  [
    /security|oauth|auth|encryption|crypto|pentest/,
    { 'technical.security': 0.7 },
  ],
  [
    /raspberry|arduino|esp32|iot|embedded|3d-print|cad|fusion360|electronics/,
    { 'technical.hardware': 0.8 },
  ],
  [
    /architecture|microservice|distributed|event-driven|monorepo/,
    { 'technical.architecture': 0.6 },
  ],
  [
    /nestjs|express|fastapi|django|spring|graphql|rest-api|backend|api\b/,
    { 'technical.backend': 0.7 },
  ],
];

// A language below this share of a repository's bytes is not what the repository is about.
const MIN_LANGUAGE_SHARE = 0.1;

/** How big the work is, 0.2..1: a 5 KB script is a trace, a 5 MB repository is a project (log scale). */
export function repoWeight(sizeKb: number): number {
  const size = Math.max(sizeKb, 1);

  return Math.min(1, Math.max(0.2, 0.2 + 0.2 * Math.log10(size)));
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** The evidence one repository gives: per skill, the strongest of what its languages and topics say. Empty when it says nothing (a docs-only repo). */
export function evidenceOf(repo: RepoFact): EvidenceItem[] {
  const total = Object.values(repo.languages).reduce((a, b) => a + b, 0);
  const base = repoWeight(repo.sizeKb);
  const strongest = new Map<string, { affinity: number; why: string }>();

  const consider = (skillId: string, affinity: number, why: string) => {
    if (!findSkill(skillId)) return;

    const known = strongest.get(skillId);

    if (!known || affinity > known.affinity) {
      strongest.set(skillId, { affinity, why });
    }
  };

  if (total > 0) {
    for (const [language, bytes] of Object.entries(repo.languages)) {
      const share = bytes / total;
      const rule = LANGUAGE_RULES[language];

      if (!rule || share < MIN_LANGUAGE_SHARE) continue;

      for (const [skillId, affinity] of Object.entries(rule)) {
        consider(skillId, affinity * share, `${language} ${percent(share)}`);
      }
    }
  }

  for (const topic of repo.topics) {
    const lower = topic.toLowerCase();

    for (const [pattern, rule] of TOPIC_RULES) {
      if (!pattern.test(lower)) continue;

      for (const [skillId, affinity] of Object.entries(rule)) {
        consider(skillId, affinity, `тема ${topic}`);
      }
    }
  }

  const pushed = repo.pushedAt.toISOString().slice(0, 10);

  return [...strongest.entries()].map(([skillId, { affinity, why }]) => {
    const text = `${repo.ref}: ${why}; ${repo.sizeKb} КБ; последний коммит ${pushed}`;

    return {
      // The name of a repository (a private one may name a client) stays in the encrypted text; the plain column holds only a digest of it.
      ref: sha(repo.ref).slice(0, 16),
      skillId,
      weight: Math.round(base * Math.min(1, affinity) * 1000) / 1000,
      text,
      observedAt: repo.pushedAt,
      hash: sha(
        `${repo.ref}|${skillId}|${repo.sizeKb}|${pushed}|${affinity.toFixed(3)}`,
      ),
    };
  });
}
