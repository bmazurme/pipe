import { ExecutionContext } from '@nestjs/common';

import { ApiKeysService } from './api-keys.service';
import { SessionsService } from './sessions.service';
import { StepUpGuard } from './step-up/step-up.guard';

// S10: what the auth services write to the security journal.
const security = () => ({ record: jest.fn() });

describe('SessionsService.createSession — sign-ins in the journal', () => {
  function setup(
    earlier: Array<{ ip: string | null; userAgent: string | null }>,
  ) {
    const repository = {
      find: jest.fn().mockResolvedValue(earlier),
      create: jest.fn((row: object) => row),
      save: jest.fn(async (row: object) => ({ id: 5, ...row })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const journal = security();

    return {
      service: new SessionsService(repository as never, journal as never),
      repository,
      journal,
    };
  }

  it('records an ordinary sign-in', async () => {
    const { service, journal } = setup([
      { ip: '203.0.113.1', userAgent: 'UA-1' },
    ]);

    await service.createSession(7, 'UA-1', '203.0.113.9');

    expect(journal.record).toHaveBeenCalledWith({
      kind: 'login',
      userId: 7,
      ip: '203.0.113.9',
      userAgent: 'UA-1',
    });
  });

  it('records a sign-in from an address and a browser the account has not used as a new device', async () => {
    const { service, journal } = setup([
      { ip: '203.0.113.1', userAgent: 'UA-1' },
    ]);

    await service.createSession(7, 'UA-9', '198.51.100.9');

    expect(journal.record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'login.new_device', userId: 7 }),
    );
  });

  it('does not call the very first sign-in new', async () => {
    const { service, journal } = setup([]);

    await service.createSession(7, 'UA-9', '198.51.100.9');

    expect(journal.record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'login' }),
    );
  });

  it('looks only at the last 90 days of that account', async () => {
    const { service, repository } = setup([]);

    await service.createSession(7, 'UA', '1.1.1.1');

    const where = repository.find.mock.calls[0][0].where;

    expect(where.userId).toBe(7);
    expect(Date.now() - where.createdAt._value.getTime()).toBeGreaterThan(
      89 * 86_400_000,
    );
    expect(Date.now() - where.createdAt._value.getTime()).toBeLessThan(
      91 * 86_400_000,
    );
  });

  it('still signs in when the earlier sessions cannot be read', async () => {
    const { service, repository, journal } = setup([]);

    repository.find.mockRejectedValue(new Error('db'));

    await expect(
      service.createSession(7, 'UA', '1.1.1.1'),
    ).resolves.toMatchObject({ id: 5 });
    expect(journal.record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'login' }),
    );
  });

  it('works without a journal', async () => {
    const repository = {
      find: jest.fn(),
      create: jest.fn((r: object) => r),
      save: jest.fn(async (r: object) => ({ id: 1, ...r })),
    };

    await expect(
      new SessionsService(repository as never).createSession(
        7,
        'UA',
        '1.1.1.1',
      ),
    ).resolves.toMatchObject({ id: 1 });
    expect(repository.find).not.toHaveBeenCalled();
  });

  it('records a device being signed out, and nothing when there was no such session', async () => {
    const { service, repository, journal } = setup([]);

    await service.revoke(5, 7);
    expect(journal.record).toHaveBeenCalledWith({
      kind: 'session.revoked',
      userId: 7,
    });

    journal.record.mockClear();
    repository.update.mockResolvedValue({ affected: 0 });
    await service.revoke(6, 7);
    expect(journal.record).not.toHaveBeenCalled();
  });
});

describe('ApiKeysService — keys in the journal', () => {
  function setup() {
    const keys: Array<Record<string, unknown>> = [];
    const repository = {
      create: jest.fn((row: object) => row),
      save: jest.fn(async (row: Record<string, unknown>) => {
        const saved = { id: keys.length + 1, createdAt: new Date(), ...row };

        keys.push(saved);

        return saved;
      }),
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const journal = security();

    return {
      service: new ApiKeysService(repository as never, journal as never),
      repository,
      journal,
    };
  }

  it('records a key that was made, with its name, scope and lifetime — never the token', async () => {
    const { service, journal } = setup();
    const created = await service.create(7, 'sync на ноуте', 'readonly', 90);

    expect(journal.record).toHaveBeenCalledWith({
      kind: 'key.created',
      userId: 7,
      subject: 'sync на ноуте',
      detail: 'readonly · 90 дн.',
    });
    expect(JSON.stringify(journal.record.mock.calls)).not.toContain(
      created.token,
    );
  });

  it('says so when a key never expires and has the full scope', async () => {
    const { service, journal } = setup();

    await service.create(7, 'k', null, null);

    expect(journal.record).toHaveBeenCalledWith(
      expect.objectContaining({ detail: 'полный · бессрочный' }),
    );
  });

  it('records a revocation by the key’s name, and nothing for a key that was not there', async () => {
    const { service, repository, journal } = setup();

    repository.findOne.mockResolvedValue({
      id: 3,
      name: 'sync',
      prefix: 'brk_abcdefgh',
    });
    await service.revoke(3, 7);
    expect(journal.record).toHaveBeenCalledWith({
      kind: 'key.revoked',
      userId: 7,
      subject: 'sync',
      detail: 'brk_abcdefgh…',
    });

    journal.record.mockClear();
    repository.update.mockResolvedValue({ affected: 0 });
    await service.revoke(4, 7);
    expect(journal.record).not.toHaveBeenCalled();
  });

  it('records a rotation as one event, not a creation and a revocation', async () => {
    const { service, repository, journal } = setup();
    const old = {
      id: 3,
      userId: 7,
      name: 'sync',
      prefix: 'brk_oldoldold',
      scope: null,
      expiresAt: null,
      createdAt: new Date(),
      keyHash: 'h-old',
    };

    repository.findOne.mockImplementation(
      async ({ where }: { where: { keyHash?: string } }) =>
        where.keyHash ? null : old,
    );

    await service.rotate(3, 7);

    expect(journal.record).toHaveBeenCalledTimes(1);
    expect(journal.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'key.rotated',
        userId: 7,
        subject: 'sync',
      }),
    );
  });

  describe('use from a new address', () => {
    const KEY = {
      id: 3,
      userId: 7,
      name: 'boards',
      prefix: 'brk_abcdefgh',
      scope: null,
      expiresAt: null,
      lastUsedAt: new Date(),
      seenIps: ['203.0.113.1'],
    };

    function used(seenIps: string[], ip: string | null) {
      const { service, repository, journal } = setup();

      repository.findOne.mockResolvedValue({ ...KEY, seenIps });

      return service
        .validate('brk_whatever-token', ip)
        .then(() => ({ repository, journal }));
    }

    it('reports a key that is used from an address it has not been seen at — and remembers it', async () => {
      const { repository, journal } = await used(
        ['203.0.113.1'],
        '198.51.100.9',
      );

      expect(journal.record).toHaveBeenCalledWith({
        kind: 'key.new_ip',
        userId: 7,
        subject: 'boards',
        detail: 'brk_abcdefgh…',
        ip: '198.51.100.9',
      });
      expect(repository.update).toHaveBeenCalledWith(3, {
        seenIps: ['203.0.113.1', '198.51.100.9'],
      });
    });

    it('says nothing for an address it knows', async () => {
      const { repository, journal } = await used(
        ['203.0.113.1'],
        '203.0.113.1',
      );

      expect(journal.record).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalledWith(
        3,
        expect.objectContaining({ seenIps: expect.anything() }),
      );
    });

    it('takes the first address a key is used from as its beginning, not as news', async () => {
      const { repository, journal } = await used([], '198.51.100.9');

      expect(journal.record).not.toHaveBeenCalled();
      expect(repository.update).toHaveBeenCalledWith(3, {
        seenIps: ['198.51.100.9'],
      });
    });

    it('remembers at most twenty, the newest', async () => {
      const many = Array.from({ length: 20 }, (_, i) => `10.0.0.${i}`);
      const { repository } = await used(many, '198.51.100.9');
      const [, patch] = repository.update.mock.calls.find(
        (call) => (call[1] as { seenIps?: string[] }).seenIps,
      )!;

      expect(patch.seenIps).toHaveLength(20);
      expect(patch.seenIps[19]).toBe('198.51.100.9');
      expect(patch.seenIps).not.toContain('10.0.0.0');
    });

    it('does nothing when the address is not known', async () => {
      const { journal } = await used(['203.0.113.1'], null);

      expect(journal.record).not.toHaveBeenCalled();
    });
  });
});

describe('StepUpGuard — dangerous actions in the journal', () => {
  const context = (user: object) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          user,
          method: 'GET',
          route: { path: '/api/v1/secrets/:id/value' },
          path: '/x',
          headers: { 'x-step-up': 'grant' },
        }),
      }),
      getHandler: () => undefined,
      getClass: () => undefined,
    }) as unknown as ExecutionContext;

  function setup(enabled: boolean) {
    const stepUp = {
      isEnabled: jest.fn().mockResolvedValue(enabled),
      enforced: jest.fn().mockReturnValue(false),
      checkGrant: jest.fn().mockReturnValue(true),
      audit: jest.fn(),
    };
    const journal = security();
    const guard = new StepUpGuard(
      stepUp as never,
      { getAllAndOverride: jest.fn().mockReturnValue(true) } as never,
      journal as never,
    );

    return { guard, journal };
  }

  it('records the action that the second factor confirmed, in words, with the route', async () => {
    const { guard, journal } = setup(true);

    await expect(
      guard.canActivate(context({ id: 7, sessionId: 4 })),
    ).resolves.toBe(true);

    expect(journal.record).toHaveBeenCalledWith({
      kind: 'action',
      userId: 7,
      subject: 'показано значение секрета',
      detail: 'GET /api/v1/secrets/:id/value · подтверждено вторым фактором',
    });
  });

  it('records the action that went through without a second factor (not set up)', async () => {
    const { guard, journal } = setup(false);

    await guard.canActivate(context({ id: 7, sessionId: 4 }));

    expect(journal.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'action',
        detail: expect.stringContaining('без второго фактора'),
      }),
    );
  });

  it('records nothing for a machine key (no session), which this guard lets through', async () => {
    const { guard, journal } = setup(true);

    await guard.canActivate(context({ id: 7 }));

    expect(journal.record).not.toHaveBeenCalled();
  });
});
