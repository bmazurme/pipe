import {
  askKeyboard,
  askText,
  createdText,
  firstTaskText,
  listText,
  manualText,
} from './repo-text';

const proposal = {
  id: 7,
  skillId: 'technical.backend',
  name: 'vector-backend-2612',
  description: 'Практика',
  status: 'proposed',
  url: null,
  isPrivate: true,
};

describe('repo text', () => {
  it('asks before anything is made, says private, and offers both buttons', () => {
    const text = askText(proposal, 'ntlstl');

    expect(text).toContain('ПРИВАТНЫЙ');
    expect(text).toContain('ntlstl/vector-backend-2612');
    expect(text).toContain('ничего не создаётся');
    expect(text).toContain('/vector_repo_name 7');
    expect(askKeyboard(7)[0].map((b) => b.callback_data)).toEqual([
      'vrp:yes:7',
      'vrp:no:7',
    ]);
  });

  it('says PUBLIC loudly when the owner turned private off', () => {
    expect(askText({ ...proposal, isPrivate: false }, null)).toContain(
      'ПУБЛИЧНЫЙ',
    );
  });

  it('warns when a repository came out public although private was asked for, with what to do', () => {
    const text = createdText(
      { ...proposal, url: 'https://github.com/a/b' },
      [],
      false,
    );

    expect(text).toContain('ПУБЛИЧНЫЙ');
    expect(text).toContain('ЧТО СДЕЛАТЬ');
    expect(text).toContain('Make private');
  });

  it('the manual way names the commands, the reason, and the way to let the bot do it', () => {
    const text = manualText(proposal, 'ntlstl', [
      'токен 1: токен не принят (401)',
    ]);

    expect(text).toContain('ЧТО СДЕЛАТЬ');
    expect(text).toContain(
      'gh repo create ntlstl/vector-backend-2612 --private --add-readme',
    );
    expect(text).toContain('VECTOR_GITHUB_TOKEN');
    expect(text).toContain('токен не принят');
  });

  it('the manual way never invents a login', () => {
    expect(manualText(proposal, null, [])).toContain(
      '<ваш-логин>/vector-backend-2612',
    );
  });

  it('lists proposals with their state, and says how to get one when there are none', () => {
    expect(listText([])).toContain('🛠');
    expect(
      listText([
        { ...proposal, status: 'created', url: 'https://github.com/a/b' },
      ]),
    ).toContain('#7 vector-backend-2612 — создан · https://github.com/a/b');
  });

  it('the first Lab task asks for a README, a task list and a skeleton, and carries the practice topic', () => {
    const task = firstTaskText(
      'technical.backend',
      'Практика: сервис очередей',
    );

    expect(task).toContain('README.md');
    expect(task).toContain('TASKS.md');
    expect(task).toContain('сервис очередей');
  });
});
