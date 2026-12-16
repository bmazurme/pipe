import {
  wantsClaudeLimits,
  wantsClusterState,
  wantsRepoState,
} from './triggers';

describe('wantsRepoState', () => {
  it.each([
    'Посмотри, какое сейчас состояние CI и что с открытыми PR',
    'Скажи, какие открытые PR сейчас висят',
    'Почему красный CI на main?',
    'Сборка упала — разберись',
    'Что с PR и как у них статус сборки',
    'List the open pull requests and say whether CI is green',
    'how many open PRs are there',
  ])('calls for it: %s', (task) => {
    expect(wantsRepoState(task)).toBe(true);
  });

  it.each([
    'Добавь в README раздел про CI',
    'Исправь тест в CI-скрипте infra/ci.sh',
    'Сделай PR-описание короче',
    'Перепиши функцию парсинга',
    '',
  ])('does not, for a passing mention: %s', (task) => {
    expect(wantsRepoState(task)).toBe(false);
  });
});

describe('wantsClaudeLimits', () => {
  it.each([
    'Сколько осталось лимита у Claude на этой неделе?',
    'Проверь лимиты Claude и скажи, хватит ли на ночь',
    'какая квота у токенов клода',
    'What are the Claude usage limits right now',
  ])('calls for it: %s', (task) => {
    expect(wantsClaudeLimits(task)).toBe(true);
  });

  it.each([
    'Добавь лимит на длину поля',
    'Ограничь размер файла лимитом 5 МБ',
    'Как Claude CLI запускается в воркере',
    '',
  ])('does not: %s', (task) => {
    expect(wantsClaudeLimits(task)).toBe(false);
  });
});

describe('wantsClusterState', () => {
  it.each([
    'Скажи, в каком состоянии платы и живы ли ноды',
    'Когда был последний бэкап?',
    'Какой последний деплой, он прошёл?',
    'Прошёл ли деплой после слияния',
    'Платы работают? Кластер упал?',
    'свежий бэкап есть',
  ])('calls for it: %s', (task) => {
    expect(wantsClusterState(task)).toBe(true);
  });

  it.each([
    'Напиши скрипт бэкапа в README',
    'Добавь кнопку деплоя на страницу',
    'Переименуй поле',
    '',
  ])('does not: %s', (task) => {
    expect(wantsClusterState(task)).toBe(false);
  });
});
