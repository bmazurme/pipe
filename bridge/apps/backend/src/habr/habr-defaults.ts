// What the digest starts with (the owner's choice, 2026-12-09): JS/TS, machine learning, AI, DevOps, algorithms, DIY; WordPress and public procurement
// are never wanted. A keyword ending in `*` is a prefix («нейросет*» matches нейросети, нейросетью); any other is a whole word or phrase, so «ии» does
// not match inside «линии». Everything is lower case with «ё» written «е» — the matcher normalises the text the same way.
export interface HabrTopic {
  key: string;
  label: string;
  /** The Habr hubs whose feeds this topic reads (…/rss/hubs/<hub>/articles/); an article from one of them is already on topic. */
  hubs: string[];
  keywords: string[];
}

export const DEFAULT_TOPICS: HabrTopic[] = [
  {
    key: 'js',
    label: 'JS/TS',
    hubs: ['javascript', 'typescript'],
    keywords: [
      'javascript',
      'typescript',
      'js',
      'ts',
      'node.js',
      'nodejs',
      'deno',
      'bun',
      'react',
      'vue',
      'angular',
      'svelte',
      'next.js',
      'nestjs',
      'vite',
      'webpack',
      'npm',
      'tsconfig',
    ],
  },
  {
    key: 'ml',
    label: 'Машинное обучение',
    hubs: ['machine_learning'],
    keywords: [
      'машинное обучение',
      'machine learning',
      'ml',
      'нейросет*',
      'нейронн*',
      'pytorch',
      'tensorflow',
      'датасет*',
      'fine-tuning',
      'дообучени*',
      'классификаци*',
      'градиентн*',
    ],
  },
  {
    key: 'ai',
    label: 'ИИ',
    hubs: ['artificial_intelligence'],
    keywords: [
      'искусственный интеллект',
      'искусственного интеллекта',
      'ии',
      'ai',
      'llm',
      'gpt',
      'chatgpt',
      'claude',
      'rag',
      'ии-агент*',
      'агентн*',
      'промпт*',
      'трансформер*',
      'языков* модел*',
    ],
  },
  {
    key: 'devops',
    label: 'DevOps',
    hubs: ['devops'],
    keywords: [
      'devops',
      'docker',
      'kubernetes',
      'k8s',
      'helm',
      'ci/cd',
      'terraform',
      'ansible',
      'github actions',
      'gitlab',
      'prometheus',
      'grafana',
      'nginx',
      'sre',
      'мониторинг*',
      'деплой*',
      'инфраструктур*',
    ],
  },
  {
    key: 'algo',
    label: 'Алгоритмы',
    hubs: ['algorithms'],
    keywords: [
      'алгоритм*',
      'структур* данных',
      'олимпиад*',
      'leetcode',
      'сложность алгоритма',
      'динамическое программирование',
      'граф*',
      'сортировк*',
    ],
  },
  {
    key: 'diy',
    label: 'DIY',
    hubs: ['diy'],
    keywords: [
      'diy',
      'своими руками',
      'arduino',
      'esp32',
      'esp8266',
      'raspberry pi',
      'микроконтроллер*',
      '3d-печат*',
      '3d принтер*',
      'паяльник*',
      'умный дом',
      'home assistant',
    ],
  },
];

export const DEFAULT_STOP_WORDS = [
  'wordpress',
  'госзакупк*',
  'тендер*',
  '44-фз',
  '223-фз',
];

export const DEFAULT_DIGEST_SIZE = 5;
export const DEFAULT_DIGEST_HOUR = 9;
export const DEFAULT_TIMEZONE = 'Europe/Moscow';
// An article older than this is not a morning pick any more.
export const MAX_AGE_HOURS = 36;
// At most this many of the digest's articles share one main topic (while there are other good ones to take).
export const PER_TOPIC_CAP = 2;

// The models asked to rate the articles, in this order: Haiku first (cheap, and the one every Claude worker has), then the other providers' models. The one
// that does not answer in time is skipped for the next; none = the digest goes by topics alone.
export const DEFAULT_LLM_MODELS = ['haiku', 'deepseek', 'qwen', 'gpt'];
export const LLM_MODEL_CHOICES = [
  'haiku',
  'sonnet',
  'opus',
  'gpt',
  'deepseek',
  'qwen',
  'codex',
];
// How many of the best by topic score are put to the model in one question.
export const LLM_BATCH = 30;
