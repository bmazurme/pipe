import { createHash } from 'node:crypto';

import type { EvidenceItem } from './evidence-rules';
import type { ParsedUpload, UploadDoc } from './upload-parse';
import { findSkill } from './taxonomy';

// What a CV or a LinkedIn export says about the owner's skills, by plain rules (no model): a word list per skill of the taxonomy. A document is a claim the
// owner made about themselves, so it weighs less than work seen in a repository (at most CLAIM_MAX against a repository's 1) and the counters keep their own
// ceiling for confidence. The text kept as evidence is a short list of what matched, never the document. Rules name taxonomy ids; the spec checks they exist.

// Each term is a regular expression source, matched case-insensitively and only as a whole word (so «sql» is not found inside «mysql», in either alphabet).
export const LEXICON: Record<string, string[]> = {
  'technical.backend': [
    'node\\.?js',
    'nest\\.?js',
    'express(?:\\.js)?',
    'fastapi',
    'django',
    'flask',
    'spring(?: boot)?',
    'laravel',
    'rails',
    'golang',
    'asp\\.net',
    'rest(?:ful)?(?: api)?',
    'grpc',
    'typeorm',
    'prisma',
    'back-?end',
    'бэк-?энд\\p{L}*',
    'микросервис\\p{L}*',
    'серверн\\p{L}* разработ\\p{L}*',
  ],
  'technical.frontend': [
    'react',
    'vue(?:\\.js)?',
    'angular',
    'svelte',
    'next\\.?js',
    'nuxt',
    'redux',
    'html',
    'css',
    'sass',
    'webpack',
    'vite',
    'javascript',
    'front-?end',
    'фронт-?энд\\p{L}*',
    'верстк\\p{L}*',
  ],
  'technical.infra': [
    'docker',
    'kubernetes',
    'k8s',
    'swarm',
    'terraform',
    'ansible',
    'ci/cd',
    'ci-cd',
    'gitlab ci',
    'github actions',
    'jenkins',
    'nginx',
    'caddy',
    'devops',
    'sre',
    'prometheus',
    'grafana',
    'linux',
    'мониторинг\\p{L}*',
    'деплой\\p{L}*',
    'инфраструктур\\p{L}*',
    'администрирован\\p{L}*',
  ],
  'technical.data': [
    'sql',
    'postgres(?:ql)?',
    'mysql',
    'clickhouse',
    'redis',
    'mongodb',
    'etl',
    'dwh',
    'data warehouse',
    'hadoop',
    'spark',
    'airflow',
    'dbt',
    'power bi',
    'tableau',
    'metabase',
    'looker',
    'datalens',
    'баз\\p{L}* данных',
  ],
  'technical.ai': [
    'llm',
    'gpt',
    'openai',
    'anthropic',
    'claude',
    'machine learning',
    'deep learning',
    'ml',
    'nlp',
    'pytorch',
    'tensorflow',
    'langchain',
    'rag',
    'prompt engineering',
    'машинн\\p{L}* обучен\\p{L}*',
    'нейросет\\p{L}*',
    'промпт\\p{L}*',
  ],
  'technical.architecture': [
    'architecture',
    'system design',
    'event-driven',
    'ddd',
    'domain-driven',
    'cqrs',
    'monorepo',
    'архитектур\\p{L}*',
  ],
  'technical.security': [
    'security',
    'oauth',
    'pentest',
    'owasp',
    'encryption',
    'siem',
    'vpn',
    'iso 27001',
    'безопасност\\p{L}*',
    'криптограф\\p{L}*',
    'шифрован\\p{L}*',
  ],
  'technical.hardware': [
    'arduino',
    'raspberry pi',
    'esp32',
    'stm32',
    'embedded',
    'iot',
    'fusion 360',
    'autocad',
    'solidworks',
    'kicad',
    'pcb',
    'cad',
    '3d[- ]?print\\p{L}*',
    '3d[- ]?печат\\p{L}*',
    'сапр',
    'схемотехник\\p{L}*',
  ],
  'analytical.requirements': [
    'requirements',
    'user stories',
    'use case',
    'business analy\\p{L}*',
    'требовани\\p{L}*',
    'бизнес-анализ\\p{L}*',
    'техническ\\p{L}* задани\\p{L}*',
    'спецификаци\\p{L}*',
  ],
  'analytical.decomposition': [
    'decomposition',
    'wbs',
    'backlog',
    'roadmap',
    'декомпозиц\\p{L}*',
    'бэклог\\p{L}*',
  ],
  'analytical.data-analysis': [
    'data analy\\p{L}*',
    'pandas',
    'excel',
    'a/b',
    'dashboard\\p{L}*',
    'kpi',
    'аналитик\\p{L}*',
    'анализ\\p{L}* данных',
    'ab[- ]?тест\\p{L}*',
    'статистик\\p{L}*',
    'метрик\\p{L}*',
    'дашборд\\p{L}*',
  ],
  'analytical.estimation': [
    'estimation',
    'budget\\p{L}*',
    'forecast\\p{L}*',
    'оценк\\p{L}* (?:сроков|стоимост\\p{L}*|трудо[её]мкост\\p{L}*)',
    'бюджетирован\\p{L}*',
    'смет\\p{L}*',
    'прогноз\\p{L}*',
  ],
  'analytical.systems': [
    'systems thinking',
    'bpmn',
    'uml',
    'системн\\p{L}* (?:мышлен\\p{L}*|анализ\\p{L}*)',
    'причинно-следственн\\p{L}*',
  ],
  'analytical.decisions': [
    'decision[- ]making',
    'prioriti[sz]ation',
    'okr',
    'strategy',
    'risk management',
    'принят\\p{L}* решен\\p{L}*',
    'приоритизац\\p{L}*',
    'стратеги\\p{L}*',
    'риск\\p{L}*',
  ],
  'sales.discovery': [
    'discovery',
    'spin',
    'jtbd',
    'custdev',
    'customer development',
    'выявлен\\p{L}* потребност\\p{L}*',
    'потребност\\p{L}* клиент\\p{L}*',
    'интервью с клиент\\p{L}*',
  ],
  'sales.presentation': [
    'presentation\\p{L}*',
    'pitch',
    'demo',
    'презентац\\p{L}*',
    'демонстрац\\p{L}*',
    'питч\\p{L}*',
    'коммерческ\\p{L}* предложен\\p{L}*',
    'публичн\\p{L}* выступлен\\p{L}*',
  ],
  'sales.negotiation': [
    'negotiat\\p{L}*',
    'tender',
    'closing',
    'переговор\\p{L}*',
    'возражен\\p{L}*',
    'закрыт\\p{L}* сделк\\p{L}*',
    'тендер\\p{L}*',
  ],
  'sales.pipeline': [
    'pipeline',
    'crm',
    'amocrm',
    'salesforce',
    'hubspot',
    'lead generation',
    'b2b',
    'sales',
    'воронк\\p{L}*',
    'битрикс\\p{L}*',
    'bitrix\\p{L}*',
    'лид\\p{L}*',
    'продаж\\p{L}*',
    'холодн\\p{L}* (?:звонк\\p{L}*|продаж\\p{L}*)',
  ],
  'sales.relationships': [
    'key account',
    'account manag\\p{L}*',
    'customer success',
    'retention',
    'ключев\\p{L}* клиент\\p{L}*',
    'клиентск\\p{L}* сервис\\p{L}*',
    'удержани\\p{L}* клиент\\p{L}*',
    'партн[её]р\\p{L}*',
  ],
  'industry.processes': [
    'business process\\p{L}*',
    'supply chain',
    'six sigma',
    'lean',
    'бизнес-процесс\\p{L}*',
    'производств\\p{L}*',
    'логистик\\p{L}*',
    'цепочк\\p{L}* поставок',
    'склад\\p{L}*',
    'оптимизац\\p{L}* процесс\\p{L}*',
  ],
  'industry.modeling': [
    'bpmn',
    'idef0',
    'aris',
    'anylogic',
    'digital twin',
    'симуляц\\p{L}*',
    'имитационн\\p{L}* моделирован\\p{L}*',
    'моделирован\\p{L}* процесс\\p{L}*',
    'цифров\\p{L}* двойник\\p{L}*',
  ],
  'industry.stakeholders': [
    'stakeholder\\p{L}*',
    'change management',
    'стейкхолдер\\p{L}*',
    'заинтересованн\\p{L}* сторон\\p{L}*',
    'согласован\\p{L}*',
    'управлен\\p{L}* (?:ожидани\\p{L}*|изменени\\p{L}*)',
  ],
  'industry.systems': [
    'erp',
    '1[сc]',
    'sap',
    'mes',
    'wms',
    'tms',
    'scada',
    'plm',
    'асу',
    'автоматизац\\p{L}*',
  ],
  'industry.economics': [
    'unit[- ]?economics',
    'p&l',
    'ebitda',
    'cac',
    'ltv',
    'roi',
    'unit[- ]?экономик\\p{L}*',
    'маржинальн\\p{L}*',
    'маржа',
    'себестоимост\\p{L}*',
    'финансов\\p{L}* модел\\p{L}*',
    'financial model\\p{L}*',
  ],
};

// A skill listed by name in LinkedIn («Go», «C») is too short for a free-text rule but is unambiguous as a whole entry.
const WHOLE_ENTRY: Record<string, string[]> = {
  go: ['technical.backend'],
  js: ['technical.frontend'],
  ts: ['technical.backend', 'technical.frontend'],
  c: ['technical.hardware'],
  'c++': ['technical.hardware'],
  r: ['technical.data'],
};

const BOUNDARY_BEFORE = '(?<![\\p{L}\\p{N}_])';
const BOUNDARY_AFTER = '(?![\\p{L}\\p{N}_])';

const COMPILED: Array<{ skillId: string; pattern: RegExp }> = Object.entries(
  LEXICON,
).flatMap(([skillId, terms]) =>
  terms.map((term) => ({
    skillId,
    pattern: new RegExp(
      `${BOUNDARY_BEFORE}(?:${term})${BOUNDARY_AFTER}`,
      'giu',
    ),
  })),
);

const MAX_TERMS_SHOWN = 8;
/** What a document may weigh at most: a claim is not work seen. */
export const CLAIM_MAX = 0.6;
const POSITION_MAX = 0.55;
const CERTIFICATE_WEIGHT = 0.4;

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The skills a piece of text speaks for, each with the distinct words that matched (lower case, in order of appearance). */
export function matchSkills(text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();

  for (const { skillId, pattern } of COMPILED) {
    pattern.lastIndex = 0;

    for (const match of text.matchAll(pattern)) {
      const word = match[0].toLowerCase();
      const list = found.get(skillId) ?? [];

      if (!list.includes(word)) list.push(word);

      found.set(skillId, list);
    }
  }

  return found;
}

/** 0.2 for one word that matched, 0.1 more for each further distinct one, never above CLAIM_MAX. */
export function claimWeight(distinctWords: number): number {
  return round(Math.min(CLAIM_MAX, 0.2 + 0.1 * Math.max(0, distinctWords - 1)));
}

/** «Jan 2021», «01/2021», «2021» → the first day of it (UTC); null when there is no year in it. */
export function parseMonthYear(value: string | undefined): Date | null {
  const text = (value ?? '').trim();
  const year = /\b(19|20)\d{2}\b/.exec(text)?.[0];

  if (!year) return null;

  const numeric = /\b(\d{1,2})[/.](?:19|20)\d{2}\b/.exec(text);
  const named = [
    'jan',
    'feb',
    'mar',
    'apr',
    'may',
    'jun',
    'jul',
    'aug',
    'sep',
    'oct',
    'nov',
    'dec',
  ].findIndex((month) => text.toLowerCase().includes(month));
  const month = numeric ? Number(numeric[1]) - 1 : named === -1 ? 0 : named;

  if (month < 0 || month > 11) return null;

  return new Date(Date.UTC(Number(year), month, 1));
}

type Draft = Omit<EvidenceItem, 'hash'> & { undated: boolean };

function seal(draft: Draft): EvidenceItem {
  const { undated, ...item } = draft;

  return {
    ...item,
    // An undated item (a CV has no date of its own) is dated by the upload, but that date is not part of the hash: the same file uploaded again changes
    // nothing, so the profile is not rebuilt (and no model is asked) for it.
    hash: sha(
      `${item.ref}|${item.skillId}|${item.weight}|${undated ? '' : item.observedAt.toISOString().slice(0, 10)}|${item.text}`,
    ),
  };
}

function shown(words: string[]): string {
  return words.slice(0, MAX_TERMS_SHOWN).join(', ');
}

function fromText(
  ref: string,
  label: string,
  text: string,
  now: Date,
): Draft[] {
  return [...matchSkills(text).entries()].map(([skillId, words]) => ({
    ref,
    skillId,
    weight: claimWeight(words.length),
    text: `${label}: ${shown(words)}`,
    observedAt: now,
    undated: true,
  }));
}

function fromSkillsList(doc: UploadDoc, now: Date): Draft[] {
  const bySkill = new Map<string, string[]>();

  for (const row of doc.rows) {
    const name = (row.name ?? '').trim();

    if (!name) continue;

    const ids = new Set<string>([
      ...matchSkills(name).keys(),
      ...(WHOLE_ENTRY[name.toLowerCase()] ?? []),
    ]);

    for (const skillId of ids) {
      const list = bySkill.get(skillId) ?? [];

      if (!list.includes(name.toLowerCase())) list.push(name.toLowerCase());

      bySkill.set(skillId, list);
    }
  }

  return [...bySkill.entries()].map(([skillId, names]) => ({
    ref: 'skills',
    skillId,
    weight: claimWeight(names.length),
    text: `LinkedIn, навыки: ${shown(names)}`,
    observedAt: now,
    undated: true,
  }));
}

function yearsBetween(from: Date, to: Date): number {
  return Math.max(0, (to.getTime() - from.getTime()) / (365.25 * 86_400_000));
}

function fromPositions(doc: UploadDoc, now: Date): Draft[] {
  return doc.rows.flatMap((row) => {
    const title = (row.title ?? '').trim();
    const company = (row['company name'] ?? '').trim();
    const started = parseMonthYear(row['started on']);
    const finished = parseMonthYear(row['finished on']);
    const end = finished ?? now;
    const matches = matchSkills(`${title}\n${row.description ?? ''}`);

    if (matches.size === 0) return [];

    // The company can be a client's name: it stays in the encrypted text, the plain column holds a digest.
    const ref = sha(
      `position|${company}|${title}|${row['started on'] ?? ''}`,
    ).slice(0, 16);
    const years = started ? yearsBetween(started, end) : 0;
    const period = `${started?.getUTCFullYear() ?? '?'}–${finished ? finished.getUTCFullYear() : 'сейчас'}`;

    return [...matches.entries()].map(([skillId, words]) => ({
      ref,
      skillId,
      weight: round(
        Math.min(
          POSITION_MAX,
          0.2 + 0.1 * (words.length - 1) + 0.05 * Math.min(4, years),
        ),
      ),
      text: `LinkedIn, позиция «${title.slice(0, 80)}»${company ? ` (${company.slice(0, 60)})` : ''}, ${period}: ${shown(words)}`,
      observedAt: end,
      undated: !finished,
    }));
  });
}

function fromCertificates(doc: UploadDoc, now: Date): Draft[] {
  return doc.rows.flatMap((row) => {
    const name = (row.name ?? '').trim();
    const authority = (row.authority ?? '').trim();
    const matches = matchSkills(`${name}\n${authority}`);

    if (!name || matches.size === 0) return [];

    const started = parseMonthYear(row['started on']);
    const ref = sha(`certificate|${name}|${authority}`).slice(0, 16);

    return [...matches.keys()].map((skillId) => ({
      ref,
      skillId,
      weight: CERTIFICATE_WEIGHT,
      text: `LinkedIn, сертификат «${name.slice(0, 100)}»${authority ? ` (${authority.slice(0, 60)})` : ''}`,
      observedAt: started ?? now,
      undated: !started,
    }));
  });
}

/** The evidence a parsed upload gives. One item per (ref, skill) — the strongest, if a row repeats — so the unique key of the table holds. */
export function evidenceFromUpload(
  parsed: ParsedUpload,
  now = new Date(),
): EvidenceItem[] {
  const drafts: Draft[] = [];

  for (const doc of parsed.docs) {
    if (doc.role === 'text')
      drafts.push(...fromText('cv', 'Резюме', doc.text, now));
    else if (doc.role === 'profile')
      drafts.push(...fromText('profile', 'LinkedIn, о себе', doc.text, now));
    else if (doc.role === 'skills') drafts.push(...fromSkillsList(doc, now));
    else if (doc.role === 'positions') drafts.push(...fromPositions(doc, now));
    else if (doc.role === 'certifications')
      drafts.push(...fromCertificates(doc, now));
  }

  const best = new Map<string, Draft>();

  for (const draft of drafts) {
    if (!findSkill(draft.skillId)) continue;

    const key = `${draft.ref}|${draft.skillId}`;
    const known = best.get(key);

    if (!known || draft.weight > known.weight) best.set(key, draft);
  }

  return [...best.values()].map(seal);
}
