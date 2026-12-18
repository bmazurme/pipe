// Where to look for material on a skill: words for Habr's archive and topics for GitHub. One entry per skill of the taxonomy (sprint-topics.spec.ts keeps
// the two lists in step). Habr words are matched at the START of a word (`архитектур` finds «архитектура», «архитектурный»), GitHub topics exactly.

export interface SkillTopics {
  habr: string[];
  github: string[];
}

export const SKILL_TOPICS: Record<string, SkillTopics> = {
  'technical.backend': {
    habr: ['бэкенд', 'backend', 'node.js', 'очеред'],
    github: ['backend', 'nodejs', 'rest-api'],
  },
  'technical.frontend': {
    habr: ['фронтенд', 'frontend', 'react', 'доступност'],
    github: ['frontend', 'react', 'web-performance'],
  },
  'technical.infra': {
    habr: ['docker', 'kubernetes', 'мониторинг', 'отказоустойчив'],
    github: ['devops', 'docker', 'observability'],
  },
  'technical.data': {
    habr: ['sql', 'postgres', 'clickhouse', 'база данных'],
    github: ['sql', 'database', 'postgresql'],
  },
  'technical.ai': {
    habr: ['llm', 'нейросет', 'gpt', 'rag'],
    github: ['llm', 'rag', 'ai-agents'],
  },
  'technical.architecture': {
    habr: ['архитектур', 'микросервис', 'паттерн', 'проектирован'],
    github: ['software-architecture', 'system-design', 'design-patterns'],
  },
  'technical.security': {
    habr: ['безопасност', 'уязвимост', 'шифрован', 'pentest'],
    github: ['security', 'cryptography', 'appsec'],
  },
  'technical.hardware': {
    habr: ['микроконтроллер', 'arduino', 'esp32', 'схемотехник'],
    github: ['esp32', 'embedded', 'raspberry-pi'],
  },
  'analytical.requirements': {
    habr: ['требовани', 'бизнес-анализ', 'user story', 'аналитик'],
    github: ['requirements-engineering', 'user-stories', 'business-analysis'],
  },
  'analytical.decomposition': {
    habr: ['декомпозици', 'планировани', 'roadmap', 'приоритизац'],
    github: ['project-management', 'planning', 'roadmap'],
  },
  'analytical.data-analysis': {
    habr: ['анализ данных', 'data science', 'pandas', 'аналитик'],
    github: ['data-analysis', 'pandas', 'data-science'],
  },
  'analytical.estimation': {
    habr: ['оценка трудозатрат', 'оценк сроков', 'estimation', 'сроки'],
    github: ['estimation', 'project-management'],
  },
  'analytical.systems': {
    habr: ['системное мышление', 'системная динамика', 'моделирован'],
    github: ['systems-thinking', 'simulation', 'system-dynamics'],
  },
  'analytical.decisions': {
    habr: ['принятие решений', 'когнитивн', 'рационал', 'приоритизац'],
    github: ['decision-making', 'decision-support'],
  },
  'sales.discovery': {
    habr: ['custdev', 'customer development', 'продаж', 'потребност'],
    github: ['sales', 'customer-development', 'crm'],
  },
  'sales.presentation': {
    habr: ['презентаци', 'питч', 'pitch', 'выступлен'],
    github: ['presentation', 'pitch-deck', 'slides'],
  },
  'sales.negotiation': {
    habr: ['переговор', 'возражени', 'договорённост'],
    github: ['negotiation', 'sales-enablement'],
  },
  'sales.pipeline': {
    habr: ['воронк', 'crm', 'лидогенерац'],
    github: ['crm', 'sales-pipeline', 'lead-generation'],
  },
  'sales.relationships': {
    habr: ['клиентск', 'retention', 'удержани', 'customer success'],
    github: ['customer-success', 'crm', 'customer-relationship'],
  },
  'industry.processes': {
    habr: ['бизнес-процесс', 'bpmn', 'регламент'],
    github: ['bpmn', 'business-process', 'workflow'],
  },
  'industry.modeling': {
    habr: [
      'моделирование процессов',
      'process mining',
      'цифровой двойник',
      'симуляц',
    ],
    github: ['process-mining', 'simulation', 'digital-twin'],
  },
  'industry.stakeholders': {
    habr: ['стейкхолдер', 'заинтересованн', 'управление изменениями'],
    github: ['stakeholder-management', 'change-management'],
  },
  'industry.systems': {
    habr: ['erp', 'mes', '1с', 'scada'],
    github: ['erp', 'mes', 'scada', 'odoo'],
  },
  'industry.economics': {
    habr: ['юнит-экономик', 'финансовая модель', 'себестоимост', 'p&l'],
    github: ['unit-economics', 'financial-modeling', 'finance'],
  },
};

export function topicsOf(skillId: string): SkillTopics {
  return SKILL_TOPICS[skillId] ?? { habr: [], github: [] };
}
