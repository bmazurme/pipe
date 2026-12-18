// The directions Vector weighs the owner's profile against: a versioned catalog of roles/niches, each as «these skills at this level» plus the words its demand
// is looked for by. The catalog is the module's own proposal (the owner has not named target roles yet — VECTOR-PLAN.md §6.3): add or change one by editing this
// list and bumping DIRECTIONS_VERSION; ids are stored on signals and forecasts, so never reuse one for another meaning.

export const DIRECTIONS_VERSION = 1;

export interface Direction {
  id: string;
  name: string;
  about: string;
  /** Skill id → the level (1..5) the direction asks for. Skills of the taxonomy only. */
  requires: Record<string, number>;
  /** GitHub topics: how many repositories with them appeared lately is the open-source side of the demand. */
  githubTopics: string[];
  /** Lower-case fragments looked for in the titles and tags of Habr articles (Russian and English spellings). */
  habrWords: string[];
}

export const DIRECTIONS: readonly Direction[] = [
  {
    id: 'tech-lead',
    name: 'Техлид / архитектор',
    about: 'Отвечает за устройство системы и решения команды',
    requires: {
      'technical.backend': 4,
      'technical.architecture': 4,
      'technical.infra': 3,
      'technical.security': 3,
      'analytical.decomposition': 4,
      'analytical.estimation': 3,
      'analytical.decisions': 4,
      'industry.stakeholders': 3,
    },
    githubTopics: ['software-architecture', 'microservices', 'system-design'],
    habrWords: ['архитектур', 'микросервис', 'техлид'],
  },
  {
    id: 'solution-engineer',
    name: 'Presale / solution-инженер',
    about: 'Собирает решение под задачу клиента и защищает его перед ним',
    requires: {
      'technical.architecture': 3,
      'technical.backend': 3,
      'technical.ai': 3,
      'analytical.requirements': 4,
      'sales.discovery': 4,
      'sales.presentation': 4,
      'sales.negotiation': 3,
      'industry.processes': 3,
    },
    githubTopics: ['integration', 'automation', 'api-integration'],
    habrWords: ['интеграц', 'пресейл', 'presale'],
  },
  {
    id: 'product-analyst',
    name: 'Продакт / бизнес-аналитик',
    about: 'Превращает потребности бизнеса в требования и измеряет результат',
    requires: {
      'analytical.requirements': 4,
      'analytical.data-analysis': 4,
      'analytical.systems': 3,
      'analytical.decisions': 4,
      'sales.discovery': 3,
      'industry.stakeholders': 4,
      'industry.economics': 3,
      'industry.modeling': 3,
      'technical.data': 3,
    },
    githubTopics: ['product-analytics', 'business-intelligence', 'analytics'],
    habrWords: ['аналитик', 'продакт', 'метрик'],
  },
  {
    id: 'ai-engineer',
    name: 'Инженер LLM-продуктов',
    about:
      'Строит продукты на языковых моделях: агенты, поиск, оценка качества',
    requires: {
      'technical.ai': 4,
      'technical.backend': 4,
      'technical.data': 3,
      'technical.architecture': 3,
      'technical.infra': 3,
      'technical.security': 2,
      'analytical.decisions': 3,
    },
    githubTopics: ['llm', 'rag', 'ai-agents'],
    habrWords: ['llm', 'нейросет', 'gpt', 'ии-агент'],
  },
  {
    id: 'devops-sre',
    name: 'DevOps / SRE',
    about:
      'Держит системы работающими: поставка, наблюдаемость, отказоустойчивость',
    requires: {
      'technical.infra': 4,
      'technical.security': 3,
      'technical.backend': 3,
      'technical.architecture': 3,
      'analytical.systems': 3,
      'analytical.estimation': 2,
    },
    githubTopics: ['devops', 'kubernetes', 'sre'],
    habrWords: ['devops', 'kubernetes', 'docker'],
  },
  {
    id: 'process-automation',
    name: 'Автоматизация бизнес-процессов / интегратор',
    about:
      'Разбирает процесс заказчика и переносит его в системы (ERP, BPM, интеграции)',
    requires: {
      'industry.processes': 4,
      'industry.modeling': 4,
      'industry.systems': 4,
      'industry.stakeholders': 4,
      'industry.economics': 3,
      'analytical.requirements': 4,
      'sales.discovery': 3,
      'technical.backend': 3,
      'technical.data': 3,
    },
    githubTopics: ['erp', 'bpmn', 'workflow-automation', 'low-code'],
    habrWords: ['erp', '1с', 'bpm', 'автоматизаци'],
  },
  {
    id: 'tech-founder',
    name: 'Технический основатель',
    about: 'Делает продукт сам и продаёт его: от прототипа до первых клиентов',
    requires: {
      'technical.backend': 3,
      'technical.architecture': 3,
      'technical.ai': 3,
      'sales.discovery': 4,
      'sales.presentation': 4,
      'sales.pipeline': 3,
      'sales.negotiation': 3,
      'sales.relationships': 4,
      'industry.economics': 4,
      'analytical.decisions': 4,
    },
    githubTopics: ['startup', 'saas', 'mvp'],
    habrWords: ['стартап', 'saas', 'mvp'],
  },
  {
    id: 'iot-embedded',
    name: 'IoT / встраиваемые системы',
    about: 'Железо и ПО вместе: датчики, платы, связь, удалённое обновление',
    requires: {
      'technical.hardware': 4,
      'technical.backend': 3,
      'technical.infra': 3,
      'technical.security': 3,
      'analytical.systems': 3,
      'industry.systems': 3,
    },
    githubTopics: ['iot', 'embedded', 'esp32', 'raspberry-pi'],
    habrWords: ['iot', 'embedded', 'микроконтроллер', 'esp32'],
  },
];

export function findDirection(id: string): Direction | undefined {
  return DIRECTIONS.find((direction) => direction.id === id);
}
