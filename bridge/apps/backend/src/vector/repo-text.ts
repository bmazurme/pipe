import { findSkill } from './taxonomy';

// What the owner reads while a practice repository is proposed and made. Pure. Every failure says what to do (the standing rule for infra messages).

const skillName = (id: string): string => findSkill(id)?.name ?? id;

export interface ProposalView {
  id: number;
  skillId: string;
  name: string;
  status: string;
  url: string | null;
  isPrivate: boolean;
}

export function askText(
  proposal: ProposalView & { description: string },
  login: string | null,
): string {
  const where = login ? `${login}/${proposal.name}` : proposal.name;

  return [
    `Vector: практический проект по навыку «${skillName(proposal.skillId)}».`,
    `Создать ${proposal.isPrivate ? 'ПРИВАТНЫЙ' : 'ПУБЛИЧНЫЙ'} репозиторий ${where} на GitHub?`,
    '',
    'Что будет: репозиторий с README; потом он подключится к Lab как проект, и Lab получит первую задачу — каркас проекта и список задач на неделю (результат придёт пулл-реквестом, ничего не вливается само).',
    'Пока не нажмёте «Создать», ничего не создаётся. Другое имя: /vector_repo_name ' +
      `${proposal.id} <имя>.`,
  ].join('\n');
}

export function askKeyboard(
  id: number,
): Array<Array<{ text: string; callback_data: string }>> {
  return [
    [
      { text: '✅ Создать', callback_data: `vrp:yes:${id}` },
      { text: '✖ Не нужно', callback_data: `vrp:no:${id}` },
    ],
  ];
}

export function createdText(
  proposal: ProposalView,
  notes: string[],
  isPrivate: boolean,
): string {
  const out = [
    `Vector: репозиторий создан — ${proposal.url ?? proposal.name} (${isPrivate ? 'приватный' : 'ПУБЛИЧНЫЙ'}).`,
    ...notes,
  ];

  if (proposal.isPrivate && !isPrivate)
    out.push(
      '⚠️ Я просил приватный, а GitHub отдал публичный.\n\nЧТО СДЕЛАТЬ: откройте репозиторий → Settings → Danger Zone → Change visibility → Make private.',
    );

  return out.join('\n');
}

/** The third way of the pool: nothing could create it, so the owner gets the commands. */
export function manualText(
  proposal: ProposalView,
  login: string | null,
  reasons: string[],
): string {
  const where = `${login ?? '<ваш-логин>'}/${proposal.name}`;
  const flag = proposal.isPrivate ? '--private' : '--public';

  return [
    `Vector: сам создать репозиторий ${where} не смог${reasons.length > 0 ? ` (${reasons.join('; ')})` : ''}.`,
    '',
    'ЧТО СДЕЛАТЬ (любой один способ):',
    `1) в терминале, где вы вошли в gh: gh repo create ${where} ${flag} --add-readme`,
    '2) или на github.com → New repository → имя ' +
      `${proposal.name}, ${proposal.isPrivate ? 'Private' : 'Public'}, Add a README.`,
    '3) чтобы бот мог сам: положите токен аккаунта в Secrets под именем VECTOR_GITHUB_TOKEN (classic, право repo — токен должен быть выпущен самим аккаунтом) и нажмите «Создать» ещё раз (/vector_repo).',
    'Подключить созданный репозиторий к Lab: страница Lab → Проекты (токену нужны Contents и Pull requests — чтение и запись).',
  ].join('\n');
}

export function listText(proposals: ProposalView[]): string {
  if (proposals.length === 0)
    return 'Репозиториев для практики пока не предлагалось. Они предлагаются кнопкой 🛠 под пунктом «практика» в недельном спринте (/vector_sprint).';

  const label: Record<string, string> = {
    proposed: 'ждёт вашего решения',
    creating: 'создаётся',
    created: 'создан',
    failed: 'не получилось — кнопка «Создать» работает снова',
    manual: 'ждёт ручного создания',
    dismissed: 'отклонён',
  };

  return [
    'Репозитории для практики:',
    ...proposals.map(
      (p) =>
        `#${p.id} ${p.name} — ${label[p.status] ?? p.status}${p.url ? ` · ${p.url}` : ''}`,
    ),
    'Переименовать предложенный: /vector_repo_name <номер> <имя>.',
  ].join('\n');
}

/** The first Lab task of a new project: a skeleton and the week's tasks. The practice item is the owner's own words about what to make. */
export function firstTaskText(skillId: string, practice: string): string {
  return [
    `Это новый учебный проект для практики навыка «${skillName(skillId)}».`,
    `Тема практики: ${practice}`,
    '',
    'Сделай:',
    '1. README.md: цель проекта в двух предложениях, что должно получиться за неделю, как проверить результат.',
    '2. TASKS.md: 4–6 задач, каждая — около часа, с критерием «готово»; порядок от простого к сложному.',
    '3. Минимальный каркас под тему (без лишних зависимостей и без секретов), чтобы можно было сразу начать с первой задачи.',
    'Ничего не выдумывай про владельца репозитория; пиши коротко и по делу.',
  ].join('\n');
}
