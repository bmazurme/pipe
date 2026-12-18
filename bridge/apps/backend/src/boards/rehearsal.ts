// The weekly rehearsal of the move (infra/failover/rehearse.sh): every dry run the failover scripts have, run from the owner's workstation, reported here.
// Pure: the service stores the reports, this decides what is worth saying. «The switch would be refused» is only useful news BEFORE the leader is down.

export type RehearsalStatus = 'ok' | 'warn' | 'bad';

export interface RehearsalCheck {
  // `switch` (the planned switch away from the current leader), `red-secrets` (red's encrypted copy is current), `age-key` (red's copy decrypts with the owner's key).
  name: string;
  ok: boolean;
  detail?: string | null;
}

export interface RehearsalData {
  host: string;
  ok: boolean;
  // Who led when it ran, and so which switch was rehearsed (`to-vm` while the home leads, `to-pi` while the VM leads).
  leader: string;
  direction: string;
  seconds?: number | null;
  checks: RehearsalCheck[];
}

export interface RehearsalRow {
  ranAt: Date;
  data: RehearsalData;
}

export interface RehearsalAssessment {
  status: RehearsalStatus;
  reasons: string[];
  lastAt: string | null;
  lastOkAt: string | null;
  direction: string | null;
  failed: RehearsalCheck[];
  nextDueAt: string | null;
}

const DAY = 86_400_000;
// Launchd starts it every Monday and the script itself runs when 6+ days have passed. A week and a half without a report is late; three weeks is the alert.
export const REHEARSAL_DUE_DAYS = 10;
export const REHEARSAL_ALERT_DAYS = 21;
const WEEK_DAYS = 7;

export const CHECK_LABELS: Record<string, string> = {
  switch: 'плановый переезд',
  'red-secrets': 'секреты на red',
  'age-key': 'ключ age',
};

function days(ms: number): number {
  return Math.floor(ms / DAY);
}

function label(name: string): string {
  return CHECK_LABELS[name] ?? name;
}

// `rows` newest first.
export function assessRehearsals(
  rows: RehearsalRow[],
  now: Date = new Date(),
): RehearsalAssessment {
  const newest = rows[0];
  const lastOk = rows.find((row) => row.data.ok);

  if (!newest) {
    return {
      status: 'warn',
      reasons: ['Репетиция переезда ещё ни разу не проводилась'],
      lastAt: null,
      lastOkAt: null,
      direction: null,
      failed: [],
      nextDueAt: null,
    };
  }

  const bad: string[] = [];
  const warn: string[] = [];
  const failed = newest.data.ok
    ? []
    : newest.data.checks.filter((check) => !check.ok);

  if (!newest.data.ok) {
    if (failed.length === 0) {
      bad.push(
        `Последняя репетиция (${newest.ranAt.toISOString().slice(0, 10)}) не прошла`,
      );
    }

    for (const check of failed) {
      bad.push(`${label(check.name)}: ${check.detail || 'причина не названа'}`);
    }
  }

  const since = now.getTime() - newest.ranAt.getTime();

  if (since > REHEARSAL_ALERT_DAYS * DAY) {
    bad.push(`Переезд не репетировали ${days(since)} дн`);
  } else if (since > REHEARSAL_DUE_DAYS * DAY) {
    warn.push(
      `Репетиция опаздывает: прошло ${days(since)} дн (раз в ${WEEK_DAYS})`,
    );
  }

  return {
    status: bad.length > 0 ? 'bad' : warn.length > 0 ? 'warn' : 'ok',
    reasons: [...bad, ...warn],
    lastAt: newest.ranAt.toISOString(),
    lastOkAt: lastOk ? lastOk.ranAt.toISOString() : null,
    direction: newest.data.direction,
    failed,
    nextDueAt: new Date(newest.ranAt.getTime() + WEEK_DAYS * DAY).toISOString(),
  };
}

function fixFor(check: RehearsalCheck, direction: string | null): string {
  const toVm = direction !== 'to-pi';

  if (check.name === 'red-secrets') {
    return '  bash infra/failover/prepare-red.sh        # обновить зашифрованную копию секретов на red';
  }

  if (check.name === 'age-key') {
    return '  AGE_IDENTITY=~/Documents/pipe-backup-key.txt bash infra/failover/prepare-red.sh --verify   # проверить, что копия на red открывается вашим ключом';
  }

  return `  bash infra/failover/${toVm ? 'switch-to-vm' : 'switch-to-pi'}.sh check   # покажет, чего именно не хватает; ничего не меняет`;
}

// The Telegram text: only when the verdict is `bad` (a failed rehearsal, or none for three weeks). Every infra message names what to do, with exact commands.
export function rehearsalAlert(assessment: RehearsalAssessment): string | null {
  if (assessment.status !== 'bad') return null;

  const fixes = assessment.failed.length
    ? Array.from(
        new Set(
          assessment.failed.map((check) => fixFor(check, assessment.direction)),
        ),
      )
    : [
        '  bash infra/failover/rehearse.sh            # на вашем Mac, в домашней сети: прогнать репетицию сейчас',
        '  bash infra/failover/install-rehearse-mac.sh status   # стоит ли еженедельный запуск',
      ];

  return [
    `⚠️ Репетиция переезда: ${assessment.reasons[0]}${assessment.reasons.length > 1 ? ` (и ещё ${assessment.reasons.length - 1})` : ''}.`,
    'Сейчас переезд на запасную площадку упрётся в это же.',
    '',
    'ЧТО СДЕЛАТЬ:',
    ...fixes,
    'Потом повторите: bash infra/failover/rehearse.sh',
  ].join('\n');
}
