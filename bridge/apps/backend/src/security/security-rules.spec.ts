import {
  BURST_COOLDOWN_MS,
  burstDue,
  describeAction,
  deviceName,
  formatSecurityAlert,
  isNewDevice,
  isSecurityKind,
  KIND_LABEL,
  notifiesAtOnce,
  SECURITY_KINDS,
  severityOf,
} from './security-rules';

describe('kinds', () => {
  it('has a severity and a label for every kind', () => {
    for (const kind of SECURITY_KINDS) {
      expect(['info', 'notice', 'alert']).toContain(severityOf(kind));
      expect(KIND_LABEL[kind]).toBeTruthy();
    }
  });

  it('knows its own kinds', () => {
    expect(isSecurityKind('login')).toBe(true);
    expect(isSecurityKind('login.nope')).toBe(false);
    expect(isSecurityKind(5)).toBe(false);
  });

  it('tells the owner at once about alarms, a new device and a key from a new address — and not about an ordinary sign-in', () => {
    for (const kind of [
      'login.emergency',
      'stepup.disabled',
      'stepup.locked',
      'stepup.recovery_used',
      'burst',
      'login.new_device',
      'key.new_ip',
    ] as const) {
      expect(notifiesAtOnce(kind)).toBe(true);
    }
    for (const kind of [
      'login',
      'session.revoked',
      'key.created',
      'key.revoked',
      'key.rejected',
      'login.denied',
      'action',
      'stepup.failed',
    ] as const) {
      expect(notifiesAtOnce(kind)).toBe(false);
    }
  });
});

describe('describeAction', () => {
  it.each([
    ['GET /api/v1/secrets/:id/value', 'показано значение секрета'],
    ['GET /api/v1/secrets/export', 'секреты выгружены в .env'],
    ['DELETE /api/v1/secrets/:id', 'секрет удалён'],
    ['PATCH /api/v1/secrets/:id', 'значение секрета заменено'],
    [
      'POST /api/v1/lab/projects',
      'токен проекта Lab изменён или проект удалён',
    ],
    [
      'PATCH /api/v1/lab/projects/:id',
      'токен проекта Lab изменён или проект удалён',
    ],
    [
      'DELETE /api/v1/lab/projects/:id',
      'токен проекта Lab изменён или проект удалён',
    ],
    ['POST /api/v1/auth/api-keys', 'ключ API выдан, заменён или отозван'],
    ['DELETE /api/v1/auth/emergency-key', 'аварийный ключ выдан или отозван'],
    ['POST /api/v1/vpn/provision', 'операция с VPN'],
    ['DELETE /api/v1/identities/:provider', 'способ входа изменён'],
    ['DELETE /api/v1/storage/:id', 'данные удалены из хранилища'],
    ['POST /api/v1/something/else', 'опасное действие'],
  ])('%s → %s', (route, words) => expect(describeAction(route)).toBe(words));
});

describe('burstDue', () => {
  const NOW = 1_000_000_000;

  it('is an alarm when enough small events piled up, and not before', () => {
    expect(burstDue('login.denied', 4, null, NOW)).toBeNull();
    expect(burstDue('login.denied', 5, null, NOW)).toMatchObject({
      count: 5,
      withinMinutes: 10,
    });
    expect(burstDue('stepup.failed', 3, null, NOW)).not.toBeNull();
    expect(burstDue('key.rejected', 10, null, NOW)).not.toBeNull();
    expect(burstDue('action', 10, null, NOW)).not.toBeNull();
  });

  it('is once per cooldown', () => {
    expect(
      burstDue('login.denied', 9, NOW - BURST_COOLDOWN_MS + 1000, NOW),
    ).toBeNull();
    expect(
      burstDue('login.denied', 9, NOW - BURST_COOLDOWN_MS, NOW),
    ).not.toBeNull();
  });

  it('has no rule for a kind that is not counted', () => {
    expect(burstDue('login', 1000, null, NOW)).toBeNull();
  });
});

describe('isNewDevice', () => {
  const earlier = [
    { ip: '203.0.113.1', userAgent: 'UA-1' },
    { ip: '203.0.113.2', userAgent: 'UA-2' },
  ];

  it('is not new when the address or the browser has been used', () => {
    expect(isNewDevice(earlier, { ip: '203.0.113.1', userAgent: 'UA-9' })).toBe(
      false,
    );
    expect(
      isNewDevice(earlier, { ip: '198.51.100.9', userAgent: 'UA-2' }),
    ).toBe(false);
  });

  it('is new when neither has', () => {
    expect(
      isNewDevice(earlier, { ip: '198.51.100.9', userAgent: 'UA-9' }),
    ).toBe(true);
  });

  it('is not new for the first sign-in of an account — there is nothing to compare with', () => {
    expect(isNewDevice([], { ip: '198.51.100.9', userAgent: 'UA-9' })).toBe(
      false,
    );
  });

  it('does not take two unknowns for a match', () => {
    expect(
      isNewDevice([{ ip: null, userAgent: null }], {
        ip: null,
        userAgent: null,
      }),
    ).toBe(true);
  });
});

describe('deviceName', () => {
  it.each([
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      'Safari · macOS',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36',
      'Chrome · Windows',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0',
      'Edge · Windows',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1',
      'Safari · iOS',
    ],
    [
      'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0',
      'Firefox · Linux',
    ],
    ['node', 'скрипт'],
    ['something odd', 'браузер'],
  ])('%s → %s', (agent, name) => expect(deviceName(agent)).toBe(name));

  it('copes with none', () => {
    expect(deviceName(null)).toBe('неизвестное устройство');
  });
});

describe('formatSecurityAlert', () => {
  it('says what happened, where from, and what to do', () => {
    expect(
      formatSecurityAlert({
        kind: 'login.new_device',
        severity: 'notice',
        ip: '198.51.100.9',
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.0 Safari/605.1.15',
        subject: null,
        detail: null,
      }),
    ).toBe(
      [
        '🟡 Безопасность: Вход с нового устройства',
        'адрес 198.51.100.9 · Safari · macOS',
        'Это были не вы? Выведите устройство из системы и смените ключи (профиль → Доступ).',
      ].join('\n'),
    );
  });

  it('marks an alarm and carries the subject and the detail', () => {
    const text = formatSecurityAlert({
      kind: 'burst',
      severity: 'alert',
      ip: null,
      userAgent: null,
      subject: '5 отклонённых попыток входа за 10 мин',
      detail: null,
    });

    expect(
      text.startsWith(
        '🔴 Безопасность: Всплеск событий\n5 отклонённых попыток входа за 10 мин',
      ),
    ).toBe(true);
  });
});
