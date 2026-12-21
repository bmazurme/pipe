import { describe, expect, it } from 'vitest';

import { type SettingsDraft, changesOf, draftOf, moveModel, problemsOf } from './settingsForm';

const settings = {
  enabled: true,
  models: ['haiku', 'deepseek'],
  llmEnabled: true,
  answersToModel: false,
  newReposPrivate: true,
  githubLogins: ['ntlstl'],
  questionsPerDay: 2,
  questionFromHour: 10,
  questionToHour: 20,
  sprintEnabled: true,
  sprintWeekday: 1,
  sprintHour: 9,
  sprintItems: 4,
  timezone: 'Europe/Moscow',
  chatTitle: null,
  lastSyncAt: null,
  lastForecastAt: null,
};

const draft = (over: Partial<SettingsDraft> = {}): SettingsDraft => ({ ...draftOf(settings), ...over });

describe('settings form', () => {
  it('sends nothing when nothing changed, and only what changed otherwise', () => {
    expect(changesOf(settings, draft())).toEqual({});
    expect(changesOf(settings, draft({ questionsPerDay: '3', timezone: ' Europe/Berlin ', models: ['gpt', 'haiku'] }))).toEqual({
      questionsPerDay: 3,
      timezone: 'Europe/Berlin',
      models: ['gpt', 'haiku'],
    });
    expect(changesOf(settings, draft({ models: ['deepseek', 'haiku'] }))).toEqual({ models: ['deepseek', 'haiku'] });
  });

  it('accepts the stored values and the edges', () => {
    expect(problemsOf(draft())).toEqual([]);
    expect(problemsOf(draft({ questionsPerDay: '0', questionFromHour: '0', questionToHour: '24', sprintHour: '21', sprintItems: '2' }))).toEqual([]);
  });

  it('names what is wrong, as the server would', () => {
    expect(problemsOf(draft({ questionsPerDay: '6' }))[0]).toContain('Вопросов в день');
    expect(problemsOf(draft({ questionsPerDay: '' }))[0]).toContain('Вопросов в день');
    expect(problemsOf(draft({ questionsPerDay: '1.5' }))[0]).toContain('Вопросов в день');
    expect(problemsOf(draft({ sprintHour: '22' }))[0]).toContain('Час спринта');
    expect(problemsOf(draft({ sprintItems: '7' }))[0]).toContain('Пунктов в спринте');
    expect(problemsOf(draft({ questionFromHour: '20', questionToHour: '20' }))).toEqual(['Окно вопросов: «с» должно быть раньше «до».']);
    expect(problemsOf(draft({ timezone: 'Mars/Olympus' }))[0]).toContain('Часовой пояс');
  });

  it('moves a model within the pool and stops at the ends', () => {
    expect(moveModel(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveModel(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveModel(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveModel(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });
});
