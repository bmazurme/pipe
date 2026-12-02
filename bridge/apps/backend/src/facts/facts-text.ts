// The text of each source's block, from plain data (so a test needs neither network nor database).
import { plain, utcStamp } from './fact-source';

export type CiLabel = 'success' | 'pending' | 'failure' | 'none';

const CI_TEXT: Record<CiLabel, string> = {
  success: 'CI зелёный',
  pending: 'CI ещё идёт',
  failure: 'CI красный',
  none: 'проверок нет',
};

export interface RepoStateFacts {
  repo: string | null;
  baseBranch: string;
  /** CI of the base branch's head; null when it could not be read. */
  base: CiLabel | null;
  pulls: Array<{
    number: number;
    title: string;
    draft: boolean;
    labels: string[];
    ci: CiLabel | null;
  }>;
  /** How many were asked for; when the list is full there may be more. */
  limit: number;
}

export function formatRepoState(
  facts: RepoStateFacts | { error: string },
  at: Date,
): string {
  if ('error' in facts) {
    return `Состояние репозитория и CI (${utcStamp(at)}): прочитать не удалось — ${plain(facts.error, 160)}. Так и напишите в результате и продолжайте с остальным.`;
  }

  const lines = [
    `Состояние репозитория${facts.repo ? ` ${plain(facts.repo, 80)}` : ''} (${utcStamp(at)}):`,
    `- Ветка ${plain(facts.baseBranch, 40)}: ${facts.base ? CI_TEXT[facts.base] : 'состояние CI прочитать не удалось'}.`,
  ];

  if (facts.pulls.length === 0) {
    lines.push('- Открытых PR нет.');
  } else {
    lines.push(
      `- Открытых PR: ${facts.pulls.length}${facts.pulls.length >= facts.limit ? ` (показаны последние ${facts.limit}, их может быть больше)` : ''}:`,
    );

    for (const pull of facts.pulls) {
      const risk = pull.labels.find((label) => label.startsWith('risk:'));
      const notes = [
        pull.ci ? CI_TEXT[pull.ci] : 'CI не прочитан',
        ...(risk ? [plain(risk, 20)] : []),
        ...(pull.draft ? ['черновик'] : []),
      ];

      lines.push(
        `  • #${pull.number} «${plain(pull.title)}» — ${notes.join(', ')}`,
      );
    }
  }

  return lines.join('\n');
}

export interface ClaudeTokenFacts {
  name: string;
  authFailed: boolean;
  limits: {
    status: string;
    isUsingOverage: boolean;
    windows: Record<string, { utilization: number; resetsAt: number | null }>;
    reportedAt: string;
  } | null;
  /** The last week; null when the token had no run in it. */
  week: { runs: number; costUsd: number | null; tokens: number } | null;
}

const WINDOW_TEXT: Record<string, string> = {
  five_hour: 'окно 5 часов',
  seven_day: 'окно 7 дней',
  seven_day_opus: 'окно 7 дней (Opus)',
  seven_day_sonnet: 'окно 7 дней (Sonnet)',
};

const STATUS_TEXT: Record<string, string> = {
  allowed: 'лимит не достигнут',
  allowed_warning: 'приближается к лимиту',
  rejected: 'лимит исчерпан',
};

function until(resetsAt: number, now: Date): string {
  const minutes = Math.max(
    0,
    Math.round((resetsAt * 1000 - now.getTime()) / 60_000),
  );
  const when = utcStamp(new Date(resetsAt * 1000)).slice(11);

  if (minutes === 0) return `сброс уже прошёл (${when})`;

  return `сброс через ${minutes >= 60 ? `${Math.floor(minutes / 60)} ч ` : ''}${minutes % 60} мин (${when})`;
}

export function formatClaudeLimits(
  tokens: ClaudeTokenFacts[],
  at: Date,
): string {
  if (tokens.length === 0) {
    return `Лимиты Claude (${utcStamp(at)}): в bridge не добавлено ни одного токена Claude, лимитов нет.`;
  }

  const lines = [
    `Лимиты Claude по токенам (${utcStamp(at)}; цифры — по последнему отчёту воркера, его возраст указан):`,
  ];

  for (const token of tokens) {
    const parts: string[] = [];

    if (token.authFailed) parts.push('токен отклонён, нужен новый');

    if (token.limits) {
      const age = Math.max(
        0,
        Math.round(
          (at.getTime() - Date.parse(token.limits.reportedAt)) / 60_000,
        ),
      );

      parts.push(
        STATUS_TEXT[token.limits.status] ??
          `статус ${plain(token.limits.status, 30)}`,
      );

      for (const [name, window] of Object.entries(token.limits.windows)) {
        parts.push(
          `${WINDOW_TEXT[name] ?? plain(name, 30)}: использовано ${Math.round(window.utilization * 100)} %${window.resetsAt === null ? '' : `, ${until(window.resetsAt, at)}`}`,
        );
      }

      if (token.limits.isUsingOverage) parts.push('идёт сверхлимитный расход');

      parts.push(
        `отчёт ${age >= 120 ? `${Math.round(age / 60)} ч` : `${age} мин`} назад`,
      );
    } else {
      parts.push('отчётов о лимитах ещё не было');
    }

    if (token.week) {
      parts.push(
        `за 7 дней: ${token.week.runs} запусков${token.week.costUsd === null ? '' : `, ≈ $${token.week.costUsd.toFixed(2)}`}, ${token.week.tokens} токенов`,
      );
    }

    lines.push(`- «${plain(token.name, 40)}»: ${parts.join('; ')}.`);
  }

  return lines.join('\n');
}

export interface ClusterFacts {
  nodes: { nodes: Array<{ label: string; state: string }>; error?: string };
  deploys: Array<{
    sha: string;
    result: string;
    detail: string | null;
    prNumbers: number[];
    at: string;
  }>;
  backup: {
    configured: boolean;
    lastBackupAt: string | null;
    rawBytes: number | null;
    error?: string;
  };
}

const NODE_TEXT: Record<string, string> = {
  ready: 'работает',
  down: 'не отвечает',
  unknown: 'состояние неизвестно',
};

const DEPLOY_TEXT: Record<string, string> = {
  deployed: 'выкачен',
  rolled_back: 'откатан назад',
  failed: 'не удался',
};

export function formatClusterState(facts: ClusterFacts, at: Date): string {
  const lines = [`Платы, выпуски и бэкап (${utcStamp(at)}):`];

  lines.push(
    facts.nodes.error
      ? `- Платы: прочитать не удалось — ${plain(facts.nodes.error, 120)}.`
      : `- Платы: ${facts.nodes.nodes.map((node) => `${plain(node.label, 20)} — ${NODE_TEXT[node.state] ?? node.state}`).join('; ')}.`,
  );

  if (facts.deploys.length === 0) {
    lines.push('- Выпуски: плата ещё не сообщала ни об одном.');
  } else {
    lines.push('- Последние выпуски (новые сверху):');

    for (const deploy of facts.deploys) {
      const prs = deploy.prNumbers.length
        ? `, PR ${deploy.prNumbers.map((n) => `#${n}`).join(' ')}`
        : '';

      lines.push(
        `  • ${deploy.sha.slice(0, 7)} — ${DEPLOY_TEXT[deploy.result] ?? deploy.result} (${utcStamp(new Date(deploy.at))}${prs})${deploy.detail ? `: ${plain(deploy.detail, 120)}` : ''}`,
      );
    }
  }

  const { backup } = facts;

  if (!backup.configured) {
    lines.push('- Бэкап базы: не настроен.');
  } else if (backup.error) {
    lines.push(
      `- Бэкап базы: прочитать состояние не удалось — ${plain(backup.error, 120)}.`,
    );
  } else if (!backup.lastBackupAt) {
    lines.push('- Бэкап базы: ни одной копии не найдено.');
  } else {
    const hours = Math.round(
      (at.getTime() - Date.parse(backup.lastBackupAt)) / 3_600_000,
    );

    lines.push(
      `- Бэкап базы: последняя копия ${utcStamp(new Date(backup.lastBackupAt))} (${hours} ч назад)${backup.rawBytes === null ? '' : `, ${(backup.rawBytes / 1_048_576).toFixed(1)} МБ`}.`,
    );
  }

  return lines.join('\n');
}
