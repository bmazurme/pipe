import type { SecuritySeverity } from '../../store/api';

// The kinds the backend's journal writes (security/security-rules.ts) and what each is called. An unknown kind (a newer backend) shows as itself.
export const KIND_LABEL: Record<string, string> = {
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
  'stepup.locked': 'Второй фактор заблокирован',
  'stepup.recovery_used': 'Использован код восстановления',
  burst: 'Всплеск событий',
};

export const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? kind;

export const KIND_OPTIONS: { value: string; content: string }[] = [
  { value: 'all', content: 'Все события' },
  ...Object.entries(KIND_LABEL).map(([value, content]) => ({ value, content })),
];

export const SEVERITY_LABEL: Record<SecuritySeverity, string> = { info: 'обычное', notice: 'заметное', alert: 'тревога' };

export const SEVERITY_THEME: Record<SecuritySeverity, 'normal' | 'warning' | 'danger'> = { info: 'normal', notice: 'warning', alert: 'danger' };

/** «Safari · macOS» out of a user-agent string — enough to recognise a device; not a parser. */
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

export const PERIODS = [
  { value: '1', content: '24 ч' },
  { value: '7', content: '7 дней' },
  { value: '30', content: '30 дней' },
  { value: '90', content: '90 дней' },
];
