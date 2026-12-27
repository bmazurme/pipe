// The fixed vocabulary the market is measured by (INCOME-PLAN.md §12: foreign boards are only market DATA — what is in demand and where it goes).
// A job counts once per term whose pattern matches its title and the board's tags/categories (lower case). Fixed on purpose: a share is only
// comparable week to week when the words it counts do not move.

export interface MarketTerm {
  key: string;
  label: string;
  pattern: RegExp;
}

export const MARKET_TERMS: MarketTerm[] = [
  { key: 'typescript', label: 'TypeScript', pattern: /\btypescript\b/ },
  { key: 'javascript', label: 'JavaScript', pattern: /\bjavascript\b/ },
  { key: 'node', label: 'Node.js', pattern: /\bnode(?:\.?js)?\b/ },
  { key: 'react', label: 'React', pattern: /\breact\b/ },
  { key: 'vue', label: 'Vue', pattern: /\bvue(?:\.?js)?\b/ },
  { key: 'python', label: 'Python', pattern: /\bpython\b/ },
  {
    key: 'go',
    label: 'Go',
    pattern: /\bgolang\b|\bgo (?:developer|engineer)\b/,
  },
  { key: 'rust', label: 'Rust', pattern: /\brust\b/ },
  { key: 'java', label: 'Java', pattern: /\bjava\b(?!script)/ },
  { key: 'dotnet', label: '.NET / C#', pattern: /\.net\b|\bc#/ },
  { key: 'cpp', label: 'C++', pattern: /c\+\+/ },
  { key: 'php', label: 'PHP', pattern: /\bphp\b|\blaravel\b/ },
  {
    key: 'mobile',
    label: 'Мобильная разработка',
    pattern: /\bios\b|\bandroid\b|react native|\bflutter\b|\bmobile\b/,
  },
  {
    key: 'sql',
    label: 'SQL / базы данных',
    pattern: /\bsql\b|postgres|mysql|database/,
  },
  {
    key: 'devops',
    label: 'DevOps / SRE',
    pattern: /\bdevops\b|\bsre\b|site reliability/,
  },
  { key: 'kubernetes', label: 'Kubernetes', pattern: /kubernetes|\bk8s\b/ },
  {
    key: 'cloud',
    label: 'Облака (AWS/GCP/Azure)',
    pattern: /\baws\b|\bgcp\b|\bazure\b|google cloud/,
  },
  {
    key: 'ai',
    label: 'AI / ML',
    pattern:
      /machine learning|\bml\b|deep learning|\bai\b|artificial intelligence/,
  },
  {
    key: 'llm',
    label: 'LLM / GenAI',
    pattern:
      /\bllms?\b|large language|\bgenai\b|generative ai|\bagents?\b|\brag\b|prompt/,
  },
  {
    key: 'data',
    label: 'Данные / аналитика',
    pattern: /data engineer|data scien|\banalytics\b|\betl\b/,
  },
  {
    key: 'security',
    label: 'Безопасность',
    pattern: /\bsecurity\b|cybersecurity|pentest/,
  },
  {
    key: 'embedded',
    label: 'Embedded / прошивки',
    pattern: /\bembedded\b|firmware|microcontroller|\brtos\b/,
  },
  { key: 'iot', label: 'IoT', pattern: /\biot\b|internet of things/ },
  {
    key: 'hardware',
    label: 'Железо / электроника',
    pattern: /\bhardware\b|electronics|\bpcb\b/,
  },
  {
    key: 'cad',
    label: 'САПР / мехдизайн',
    pattern:
      /\bcad\b|solidworks|fusion 360|autocad|mechanical design|mechanical engineer/,
  },
  { key: 'fullstack', label: 'Full-stack', pattern: /full[- ]?stack/ },
  { key: 'frontend', label: 'Frontend', pattern: /front[- ]?end/ },
  { key: 'backend', label: 'Backend', pattern: /back[- ]?end/ },
  {
    key: 'qa',
    label: 'QA / тестирование',
    pattern: /\bqa\b|test automation|quality assurance/,
  },
  {
    key: 'web3',
    label: 'Blockchain / Web3',
    pattern: /blockchain|\bweb3\b|\bcrypto\b|solidity/,
  },
  {
    key: 'product',
    label: 'Продакт',
    pattern: /product manager|product owner/,
  },
  { key: 'design', label: 'Дизайн (UX/UI)', pattern: /\bux\b|\bui\b|designer/ },
  {
    key: 'sales',
    label: 'Продажи',
    pattern: /\bsales\b|account executive|business development/,
  },
  { key: 'marketing', label: 'Маркетинг', pattern: /marketing|\bseo\b/ },
  {
    key: 'support',
    label: 'Поддержка клиентов',
    pattern: /customer support|customer success|support engineer/,
  },
];

export function termsOf(text: string): string[] {
  const lower = text.toLowerCase();

  return MARKET_TERMS.filter((term) => term.pattern.test(lower)).map(
    (term) => term.key,
  );
}
