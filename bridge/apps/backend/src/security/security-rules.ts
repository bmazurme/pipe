// S10 — the security journal's rules. Everything that touches who gets in, which keys exist and are used, and which dangerous actions were taken
// is written as one event with one of these kinds; the rules below decide how serious it is, whether the owner is told at once, and which
// pile-ups of small events (five refused sign-ins in ten minutes) are themselves an alarm. Pure — SecurityEventsService stores and sends.

export type SecuritySeverity = 'info' | 'notice' | 'alert';

export const SECURITY_KINDS = [
  // Sign-in
  'login', // a session was opened
  'login.new_device', // …from an address and a browser this account has not used in the last 90 days
  'login.denied', // a provider account, or an emergency key, was refused
  'login.emergency', // the last-resort key was used: it bypasses both OAuth providers
  'session.revoked', // a device was signed out
  // Keys
  'key.created',
  'key.rotated',
  'key.revoked',
  'key.rejected', // a request with a key that does not exist, was revoked or expired
  'key.new_ip', // a personal key used from an address it has not been seen at
  // Dangerous actions (the ones behind the second factor) and the factor itself
  'action', // reveal / export / delete a secret, issue or remove a key, provision a VPN, change a sign-in method, delete data
  'stepup.enabled',
  'stepup.disabled',
  'stepup.failed',
  'stepup.locked',
  'stepup.recovery_used',
  // What the rules themselves raise
  'burst', // many small events in a short time
] as const;

export type SecurityKind = (typeof SECURITY_KINDS)[number];

export const isSecurityKind = (value: unknown): value is SecurityKind =>
  typeof value === 'string' &&
  (SECURITY_KINDS as readonly string[]).includes(value);

const SEVERITY: Record<SecurityKind, SecuritySeverity> = {
  login: 'info',
  'login.new_device': 'notice',
  'login.denied': 'notice',
  'login.emergency': 'alert',
  'session.revoked': 'info',
  'key.created': 'info',
  'key.rotated': 'info',
  'key.revoked': 'info',
  'key.rejected': 'notice',
  'key.new_ip': 'notice',
  action: 'info',
  'stepup.enabled': 'notice',
  'stepup.disabled': 'alert',
  'stepup.failed': 'notice',
  'stepup.locked': 'alert',
  'stepup.recovery_used': 'alert',
  burst: 'alert',
};

export const severityOf = (kind: SecurityKind): SecuritySeverity =>
  SEVERITY[kind];

/** What each kind is called on the page, and in the Telegram message. */
export const KIND_LABEL: Record<SecurityKind, string> = {
  login: 'Вход',
  'login.new_device': 'Вход с нового устройства',
  'login.denied': 'Вход отклонён',
  'login.emergency': 'Вход по аварийному ключу',
  'session.revoked': 'Устройство выведено из системы',
  'key.created': 'Ключ создан',
  'key.rotated': 'Ключ заменён',
  'key.revoked': 'Ключ отозван',
  'key.rejected': 'Запрос с недействительным ключом',
  'key.new_ip': 'Ключ использован с нового адреса',
  action: 'Опасное действие',
  'stepup.enabled': 'Второй фактор включён',
  'stepup.disabled': 'Второй фактор выключен',
  'stepup.failed': 'Неверный код второго фактора',
  'stepup.locked': 'Второй фактор заблокирован после неверных кодов',
  'stepup.recovery_used': 'Использован код восстановления',
  burst: 'Всплеск событий',
};

/** A route behind the second factor, in words. The route is the guard's own «METHOD /path» — nothing from the request body. */
const ACTIONS: Array<[RegExp, string]> = [
  [/^GET \/api\/v1\/secrets\/:id\/value$/, 'показано значение секрета'],
  [/^GET \/api\/v1\/secrets\/export$/, 'секреты выгружены в .env'],
  [/^DELETE \/api\/v1\/secrets\//, 'секрет удалён'],
  [/^PATCH \/api\/v1\/secrets\/:id$/, 'значение секрета заменено'],
  [
    /^(POST|PATCH|DELETE) \/api\/v1\/lab\/projects/,
    'токен проекта Lab изменён или проект удалён',
  ],
  [/\/api-keys/, 'ключ API выдан, заменён или отозван'],
  [/\/emergency-key/, 'аварийный ключ выдан или отозван'],
  [/\/vpn/, 'операция с VPN'],
  [/\/identities/, 'способ входа изменён'],
  [/\/storage/, 'данные удалены из хранилища'],
];

export function describeAction(route: string): string {
  return ACTIONS.find(([test]) => test.test(route))?.[1] ?? 'опасное действие';
}

// --- piles of small events -----------------------------------------------------------------------------------------------------------------

export interface BurstRule {
  /** How many of this kind… */
  count: number;
  /** …within this many minutes make an alarm. */
  withinMinutes: number;
  what: string;
}

export const BURST_RULES: Partial<Record<SecurityKind, BurstRule>> = {
  'login.denied': {
    count: 5,
    withinMinutes: 10,
    what: 'отклонённых попыток входа',
  },
  'key.rejected': {
    count: 10,
    withinMinutes: 10,
    what: 'запросов с недействительным ключом',
  },
  'stepup.failed': {
    count: 3,
    withinMinutes: 10,
    what: 'неверных кодов второго фактора',
  },
  action: { count: 10, withinMinutes: 10, what: 'опасных действий' },
};

/** One alarm per kind per this long, so a pile-up does not become a pile of messages. */
export const BURST_COOLDOWN_MS = 30 * 60_000;

export function burstDue(
  kind: SecurityKind,
  recent: number,
  lastAlertMs: number | null,
  nowMs: number,
): BurstRule | null {
  const rule = BURST_RULES[kind];

  if (!rule || recent < rule.count) return null;
  if (lastAlertMs !== null && nowMs - lastAlertMs < BURST_COOLDOWN_MS)
    return null;

  return rule;
}

// --- a device the account has not used ----------------------------------------------------------------------------------------------------------

export const KNOWN_DEVICE_DAYS = 90;

/**
 * A sign-in is from a new device when the account has signed in before and neither the address nor the browser appears among the sessions of
 * the last KNOWN_DEVICE_DAYS. The very first sign-in of an account is not «new» — there is nothing to compare with.
 */
export function isNewDevice(
  earlier: Array<{ ip: string | null; userAgent: string | null }>,
  now: { ip: string | null; userAgent: string | null },
): boolean {
  if (earlier.length === 0) return false;

  return !earlier.some(
    (session) =>
      (now.ip !== null && session.ip === now.ip) ||
      (now.userAgent !== null && session.userAgent === now.userAgent),
  );
}

/** «Safari on macOS» out of a user-agent string — enough to recognise a device in a message; not a parser. */
export function deviceName(userAgent: string | null): string {
  if (!userAgent) return 'неизвестное устройство';

  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /OPR\/|Opera/.test(userAgent)
      ? 'Opera'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Chrome\//.test(userAgent)
          ? 'Chrome'
          : /Safari\//.test(userAgent)
            ? 'Safari'
            : /curl|node|python|axios|undici/i.test(userAgent)
              ? 'скрипт'
              : 'браузер';
  const system = /iPhone|iPad|iOS/.test(userAgent)
    ? 'iOS'
    : /Android/.test(userAgent)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(userAgent)
        ? 'macOS'
        : /Windows/.test(userAgent)
          ? 'Windows'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : null;

  return system ? `${browser} · ${system}` : browser;
}

// --- the message to the owner -------------------------------------------------------------------------------------------------------------------

export interface AlertEvent {
  kind: SecurityKind;
  severity: SecuritySeverity;
  ip: string | null;
  userAgent: string | null;
  subject: string | null;
  detail: string | null;
}

export function formatSecurityAlert(event: AlertEvent): string {
  const icon = event.severity === 'alert' ? '🔴' : '🟡';
  const where = [
    event.ip ? `адрес ${event.ip}` : null,
    event.userAgent ? deviceName(event.userAgent) : null,
  ].filter(Boolean);

  return [
    `${icon} Безопасность: ${KIND_LABEL[event.kind]}`,
    ...(event.subject ? [event.subject] : []),
    ...(event.detail ? [event.detail] : []),
    ...(where.length > 0 ? [where.join(' · ')] : []),
    'Это были не вы? Выведите устройство из системы и смените ключи (профиль → Доступ).',
  ].join('\n');
}

/** Whether an event goes to Telegram at once: anything the rules call an alert, and a sign-in or a key from somewhere new. */
export function notifiesAtOnce(kind: SecurityKind): boolean {
  return (
    severityOf(kind) === 'alert' ||
    kind === 'login.new_device' ||
    kind === 'key.new_ip'
  );
}
