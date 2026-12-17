// What to tell the owner about the keys that sign reports releases, and when. Pure: the service reads the signing status and the dates of the
// messages already sent, this decides which are due. Bridge cannot see a password manager, so the backup message is a periodic reminder with the
// exact commands — the two things it CAN see are said at once: a key that does not read, and signing that was on and is now off.

import type { ReportsReleaseSigningStatus } from './reports-release.service';

export type ReminderKind = 'backup' | 'invalid' | 'vanished';

/** How long a kind is quiet after it was said. */
export const REMINDER_EVERY_MS: Record<ReminderKind, number> = {
  backup: 90 * 24 * 3_600_000,
  invalid: 7 * 24 * 3_600_000,
  vanished: 7 * 24 * 3_600_000,
};

/** Reminders that are about something broken, not a routine: they may come through the quiet hours. */
export const URGENT: Record<ReminderKind, boolean> = {
  backup: false,
  invalid: true,
  vanished: true,
};

export interface ReminderState {
  /** When each kind was last said; absent = never. */
  sentAt: Partial<Record<ReminderKind, Date>>;
  /** Signing was seen on at some point (this bridge's database remembers it across restarts and across a move to another site). */
  seenEnabled: boolean;
}

export interface DueReminder {
  kind: ReminderKind;
  text: string;
  urgent: boolean;
}

const due = (state: ReminderState, kind: ReminderKind, now: Date) => {
  const last = state.sentAt[kind];

  return !last || now.getTime() - last.getTime() >= REMINDER_EVERY_MS[kind];
};

const BACKUP_TEXT = (keyIds: string[]) =>
  [
    `Ключи подписи релизов reports: на bridge подписывает ${keyIds.length === 1 ? 'ключ' : 'ключи'} ${keyIds.join(', ')}.`,
    'Потеряете приватную половину — reports перестанут ставить релизы кнопкой (подпись не сойдётся), придётся обновляться вручную.',
    '',
    'ЧТО СДЕЛАТЬ (раз в квартал, 2 минуты):',
    '1. На Mac, где лежат ключи: ls -l ~/.pipe-release-keys — должны быть active.private и spare.private (права -rw-------).',
    '2. Убедитесь, что обе приватные строки есть в менеджере паролей (не в репозитории и не в чате). Если нет — положите: cat ~/.pipe-release-keys/active.private  и  cat ~/.pipe-release-keys/spare.private.',
    '3. Проверьте, что bridge подписывает ожидаемым ключом: curl https://<bridge>/api/v1/reports-release/signing — keyIds должен содержать id из reports/packages/server/src/updates/trusted-keys.ts.',
    '',
    'Это напоминание можно выключить: REPORTS_RELEASE_KEY_REMINDER=off в окружении bridge.',
  ].join('\n');

const INVALID_TEXT = (invalid: number, keyIds: string[]) =>
  [
    `Подпись релизов reports: на bridge не читается ключей в REPORTS_RELEASE_SIGNING_KEYS — ${invalid}. Рабочие: ${keyIds.length > 0 ? keyIds.join(', ') : 'нет'}.`,
    keyIds.length > 0
      ? 'Релизы подписываются остальными ключами, но запасной ключ может не работать, когда он понадобится.'
      : 'Релизы сейчас НЕ подписываются, а reports с доверенными ключами откажутся их ставить.',
    '',
    'ЧТО СДЕЛАТЬ:',
    '1. Нужен Ed25519, PKCS#8 DER в base64, ключи через запятую. Возьмите строку из менеджера паролей (~/.pipe-release-keys/*.private на Mac).',
    '2. VM: sudo /usr/local/lib/pipe-bridge-cloud/deploy-cloud.sh set REPORTS_RELEASE_SIGNING_KEYS  (значение со stdin), затем deploy-cloud.sh up --as-leader с теми же образами.',
    '3. Pi (white): ~/bridge-pi/secrets.sh set REPORTS_RELEASE_SIGNING_KEYS  (значение со stdin).',
    '4. Проверьте: curl https://<bridge>/api/v1/reports-release/signing — invalid должен стать 0.',
  ].join('\n');

const VANISHED_TEXT = [
  'Подпись релизов reports была включена и пропала: на этом bridge нет ни одного рабочего ключа в REPORTS_RELEASE_SIGNING_KEYS.',
  'Вероятная причина — переезд на другой сайт (failover) без переноса секрета, либо переменную стёрли при передеплое.',
  'Пока так, релизы reports идут без подписи, а reports с доверенными ключами откажутся их ставить («релиз не подписан»).',
  '',
  'ЧТО СДЕЛАТЬ:',
  '1. Возьмите active.private из менеджера паролей (или с Mac: ~/.pipe-release-keys/active.private).',
  '2. VM: sudo /usr/local/lib/pipe-bridge-cloud/deploy-cloud.sh set REPORTS_RELEASE_SIGNING_KEYS  (значение со stdin), затем deploy-cloud.sh up --as-leader с теми же образами.',
  '3. Pi (white): ~/bridge-pi/secrets.sh set REPORTS_RELEASE_SIGNING_KEYS  (значение со stdin).',
  '4. Проверьте: curl https://<bridge>/api/v1/reports-release/signing — enabled должен стать true.',
  'Если подпись выключили намеренно — уберите доверенные ключи из trusted-keys.ts в reports и скажите мне, чтобы это напоминание больше не приходило.',
].join('\n');

export function dueReminders(
  status: ReportsReleaseSigningStatus,
  state: ReminderState,
  now: Date,
): DueReminder[] {
  const out: DueReminder[] = [];

  if (status.invalid > 0 && due(state, 'invalid', now)) {
    out.push({
      kind: 'invalid',
      text: INVALID_TEXT(status.invalid, status.keyIds),
      urgent: URGENT.invalid,
    });
  }

  if (!status.enabled) {
    // Only «was on, now off» is a fault; a bridge that never signed has nothing to say. An unreadable key already said its own message above.
    if (
      state.seenEnabled &&
      status.invalid === 0 &&
      due(state, 'vanished', now)
    ) {
      out.push({
        kind: 'vanished',
        text: VANISHED_TEXT,
        urgent: URGENT.vanished,
      });
    }

    return out;
  }

  if (due(state, 'backup', now)) {
    out.push({
      kind: 'backup',
      text: BACKUP_TEXT(status.keyIds),
      urgent: URGENT.backup,
    });
  }

  return out;
}
