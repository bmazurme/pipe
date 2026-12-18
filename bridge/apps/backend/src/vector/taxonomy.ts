// The skills Vector measures — a fixed, versioned list, so that two profiles a month apart can be compared and a direction (a role, a niche) can be
// described as «these skills at this level». Four dimensions, the owner's own: technical competence, analytical thinking, sales, understanding of
// industry processes. Skills have stable ids (they are stored on evidence and profiles); change a name freely, never an id — add a new one and bump
// TAXONOMY_VERSION when the meaning of the list changes, so old profiles say which list they were built on.

export const TAXONOMY_VERSION = 1;

export const DIMENSIONS = [
  'technical',
  'analytical',
  'sales',
  'industry',
] as const;

export type Dimension = (typeof DIMENSIONS)[number];

export interface Skill {
  /** Stable id: `<dimension>.<name>`. */
  id: string;
  dimension: Dimension;
  /** Short name shown to the owner. */
  name: string;
  /** What counts as having it — what the interview and the model look for. */
  about: string;
}

export const DIMENSION_TITLES: Record<Dimension, string> = {
  technical: 'Техническая компетенция',
  analytical: 'Аналитическое мышление',
  sales: 'Продажи',
  industry: 'Понимание отраслевых процессов',
};

export const SKILLS: readonly Skill[] = [
  {
    id: 'technical.backend',
    dimension: 'technical',
    name: 'Серверная разработка',
    about:
      'API, базы данных, очереди, фоновые задачи; TypeScript/Node и другие языки',
  },
  {
    id: 'technical.frontend',
    dimension: 'technical',
    name: 'Клиентская разработка',
    about: 'Интерфейсы, состояние, доступность, производительность в браузере',
  },
  {
    id: 'technical.infra',
    dimension: 'technical',
    name: 'Инфраструктура и эксплуатация',
    about:
      'Контейнеры, оркестрация, CI/CD, резервные копии, мониторинг, отказоустойчивость',
  },
  {
    id: 'technical.data',
    dimension: 'technical',
    name: 'Данные и SQL',
    about: 'Моделирование, запросы, миграции, хранилища, отчётность',
  },
  {
    id: 'technical.ai',
    dimension: 'technical',
    name: 'ИИ и модели в продуктах',
    about:
      'Применение LLM и ML в продукте: подсказки, оценка качества, стоимость, отказ провайдера',
  },
  {
    id: 'technical.architecture',
    dimension: 'technical',
    name: 'Архитектура систем',
    about:
      'Границы модулей, компромиссы, масштабирование, миграции без остановки',
  },
  {
    id: 'technical.security',
    dimension: 'technical',
    name: 'Безопасность',
    about: 'Секреты, доступы, изоляция, разбор инцидентов',
  },
  {
    id: 'technical.hardware',
    dimension: 'technical',
    name: 'Железо и САПР',
    about: 'Одноплатные компьютеры, сети, CAD/САПР, прототипирование',
  },
  {
    id: 'analytical.requirements',
    dimension: 'analytical',
    name: 'Разбор требований',
    about: 'Из расплывчатой просьбы — проверяемая постановка, критерии приёмки',
  },
  {
    id: 'analytical.decomposition',
    dimension: 'analytical',
    name: 'Декомпозиция задач',
    about: 'Разбить большое на небольшие проверяемые шаги, выбрать порядок',
  },
  {
    id: 'analytical.data-analysis',
    dimension: 'analytical',
    name: 'Анализ данных',
    about:
      'Найти закономерность в цифрах, отличить сигнал от шума, проверить гипотезу',
  },
  {
    id: 'analytical.estimation',
    dimension: 'analytical',
    name: 'Оценка сроков и стоимости',
    about: 'Оценки с диапазоном, учёт рисков, сверка плана с фактом',
  },
  {
    id: 'analytical.systems',
    dimension: 'analytical',
    name: 'Системное мышление',
    about: 'Связи и обратные связи, побочные эффекты решений, узкие места',
  },
  {
    id: 'analytical.decisions',
    dimension: 'analytical',
    name: 'Принятие решений',
    about: 'Варианты, критерии, цена ошибки, фиксация решения и причин',
  },
  {
    id: 'sales.discovery',
    dimension: 'sales',
    name: 'Выявление потребностей',
    about: 'Вопросы клиенту, боль и бюджет, кто решает',
  },
  {
    id: 'sales.presentation',
    dimension: 'sales',
    name: 'Презентация решения',
    about: 'Показать ценность на языке клиента, демо, коммерческое предложение',
  },
  {
    id: 'sales.negotiation',
    dimension: 'sales',
    name: 'Переговоры и возражения',
    about: 'Цена, условия, сроки; работа с возражениями',
  },
  {
    id: 'sales.pipeline',
    dimension: 'sales',
    name: 'Воронка и сопровождение сделки',
    about: 'Источники лидов, этапы, конверсия, сроки цикла, повторные продажи',
  },
  {
    id: 'sales.relationships',
    dimension: 'sales',
    name: 'Отношения с клиентами',
    about: 'Доверие, долгие отношения, рекомендации, разбор конфликтов',
  },
  {
    id: 'industry.processes',
    dimension: 'industry',
    name: 'Бизнес-процессы отрасли',
    about:
      'Как устроена работа клиента от заявки до результата; где теряются время и деньги',
  },
  {
    id: 'industry.modeling',
    dimension: 'industry',
    name: 'Моделирование процессов',
    about:
      'Описать процесс (схема, роли, документы), найти что автоматизировать',
  },
  {
    id: 'industry.stakeholders',
    dimension: 'industry',
    name: 'Участники и их интересы',
    about: 'Кто на что влияет, чьё согласие нужно, где конфликт интересов',
  },
  {
    id: 'industry.systems',
    dimension: 'industry',
    name: 'Учётные системы отрасли',
    about: 'ERP/CRM/учёт, интеграции, форматы данных и документов',
  },
  {
    id: 'industry.economics',
    dimension: 'industry',
    name: 'Экономика и рынок',
    about: 'Из чего складывается цена и маржа, конкуренты, регулирование',
  },
];

export function skillsOf(dimension: Dimension): Skill[] {
  return SKILLS.filter((skill) => skill.dimension === dimension);
}

export function findSkill(id: string): Skill | undefined {
  return SKILLS.find((skill) => skill.id === id);
}
