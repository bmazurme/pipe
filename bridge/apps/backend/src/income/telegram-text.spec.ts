import {
  failureText,
  ideaButtons,
  ideaText,
  summaryText,
} from './telegram-text';

const idea = {
  title: 'Корпуса под заказ',
  problem: 'Малым сериям нужны корпуса',
  audience: 'Мастерские',
  whyOwner: '',
  firstStep: 'Три образца',
  validation: '',
  revenue: 'от 3000 ₽',
  effortHours: 20,
  iteration: 2,
  model: 'haiku',
};

describe('income telegram texts', () => {
  it('an idea: title with its version, the filled fields only, the effort and the model, and how to comment', () => {
    const text = ideaText(idea);

    expect(text).toContain('💡 Корпуса под заказ (версия 2)');
    expect(text).toContain('Проблема: Малым сериям нужны корпуса');
    expect(text).not.toContain('Почему вы:');
    expect(text).toContain('≈ 20 ч до первой версии · haiku');
    expect(text).toContain('Ответьте на это сообщение');
  });

  it('cuts an idea that would not fit in one message', () => {
    expect(
      ideaText({ ...idea, problem: 'x'.repeat(5000) }).length,
    ).toBeLessThanOrEqual(3900);
  });

  it('buttons carry the idea id under the module prefix', () => {
    expect(
      ideaButtons(7)
        .flat()
        .map((b) => b.callback_data),
    ).toEqual(['inc:l:7', 'inc:d:7', 'inc:v:7', 'inc:h:7']);
  });

  it('a summary says how many, who and why, with what to do', () => {
    expect(summaryText(1, 'qwen', 'develop')).toContain(
      '1 новая идея (qwen, развитие)',
    );
    expect(summaryText(4, 'haiku', 'schedule')).toContain('ЧТО СДЕЛАТЬ');
  });

  it('a failure carries the reason and the command that fixes it', () => {
    const text = failureText('идеи не получены', {
      ok: false,
      reason: 'budget',
      status: 'недельный лимит запросов (300) исчерпан',
    });

    expect(text).toContain(
      '⚠️ Доход: идеи не получены — недельный лимит запросов (300) исчерпан',
    );
    expect(text).toContain('/income_budget');
  });
});
