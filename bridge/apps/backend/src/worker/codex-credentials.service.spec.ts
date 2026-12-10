import { BadRequestException } from '@nestjs/common';

import { CodexCredentialsService } from './codex-credentials.service';

const goodAuth = (refresh = 'r1') =>
  JSON.stringify({ tokens: { access_token: 'a', refresh_token: refresh } });

function make(row: Record<string, unknown> | null = null) {
  const saved: Record<string, unknown>[] = [];
  const repo = {
    create: (value: object) => ({ ...value }),
    save: jest.fn(async (value: Record<string, unknown>) => {
      saved.push({ ...value });

      return { id: 1, createdAt: new Date(), ...value };
    }),
    findOne: jest.fn(async () => (row ? { ...row } : null)),
    findOneByOrFail: jest.fn(async () => ({ id: 3, authJson: goodAuth() })),
    query: jest.fn(),
    delete: jest.fn(async () => ({ affected: 1 })),
    find: jest.fn(async () => []),
  };
  const notifier = { send: jest.fn(async () => true) };
  const service = new CodexCredentialsService(repo as never, notifier as never);

  return { service, repo, notifier, saved };
}

describe('CodexCredentialsService', () => {
  it('stores an uploaded sign-in, and refuses one that is not a ChatGPT sign-in', async () => {
    const { service, saved } = make();

    await service.create(7, 'личный', goodAuth());
    expect(saved[0]).toMatchObject({
      userId: 7,
      name: 'личный',
      leaseToken: null,
      authFailedAt: null,
    });
    await expect(service.create(7, 'x', '{}')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('leases a free sign-in atomically for one run, with a fresh token, and returns the decrypted file', async () => {
    const { service, repo } = make();

    repo.query.mockResolvedValue([[{ id: 3 }], 1]);
    const lease = await service.acquire(7, 'job 12', 60_000);

    expect(lease).toMatchObject({ credentialId: 3, authJson: goodAuth() });
    expect(lease!.leaseToken).toMatch(/^[0-9a-f]{48}$/);
    const [sql, params] = repo.query.mock.calls[0];

    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('"authFailedAt" IS NULL');
    expect(params).toEqual([lease!.leaseToken, '60000', 'job 12', 7]);
  });

  it('answers null when every sign-in is busy or dead', async () => {
    const { service, repo } = make();

    repo.query.mockResolvedValue([[], 0]);
    expect(await service.acquire(7, 'job 1', 1000)).toBeNull();
  });

  it('on release keeps the sign-in the CLI refreshed and frees it', async () => {
    const { service, saved, notifier } = make({
      id: 3,
      userId: 7,
      name: 'n',
      leaseToken: 't',
      authJson: goodAuth('old'),
    });

    expect(
      await service.release(7, 3, 't', { authJson: goodAuth('new') }),
    ).toEqual({ released: true });
    expect(JSON.parse(saved[0].authJson as string).tokens.refresh_token).toBe(
      'new',
    );
    expect(saved[0]).toMatchObject({
      leaseToken: null,
      leaseUntil: null,
      leaseHolder: null,
    });
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('a wrong lease token changes nothing (a late worker must not overwrite a newer sign-in)', async () => {
    const { service, repo } = make({
      id: 3,
      userId: 7,
      leaseToken: 'current',
      authJson: goodAuth(),
    });

    expect(
      await service.release(7, 3, 'stale', { authJson: goodAuth('x') }),
    ).toEqual({ released: false });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('keeps the stored sign-in when the worker returns an unusable file', async () => {
    const { service, saved } = make({
      id: 3,
      userId: 7,
      leaseToken: 't',
      authJson: goodAuth('old'),
    });

    await service.release(7, 3, 't', { authJson: 'garbage' });
    expect(JSON.parse(saved[0].authJson as string).tokens.refresh_token).toBe(
      'old',
    );
  });

  it('marks a dead sign-in (no further leases) and tells the owner; a passing failure is not marked', async () => {
    const dead = make({
      id: 3,
      userId: 7,
      name: 'личный',
      leaseToken: 't',
      authJson: goodAuth(),
    });

    await dead.service.release(7, 3, 't', {
      failure:
        'Your access token could not be refreshed because your refresh token was already used.',
    });
    expect(dead.saved[0].authFailedAt).toBeInstanceOf(Date);
    expect(dead.notifier.send).toHaveBeenCalledWith(
      expect.stringContaining('Вход Codex «личный» больше не работает'),
    );

    const passing = make({
      id: 3,
      userId: 7,
      name: 'n',
      leaseToken: 't',
      authJson: goodAuth(),
    });

    await passing.service.release(7, 3, 't', { failure: 'rate limit reached' });
    expect(passing.saved[0].authFailedAt).toBeUndefined();
    expect(passing.notifier.send).not.toHaveBeenCalled();
  });

  it('a replaced sign-in loses its failure mark and lease', async () => {
    const { service, saved } = make({
      id: 3,
      userId: 7,
      authFailedAt: new Date(),
      authFailedReason: 'x',
      leaseToken: 't',
    });

    await service.replace(3, 7, goodAuth('fresh'));
    expect(saved[0]).toMatchObject({
      authFailedAt: null,
      authFailedReason: null,
      leaseToken: null,
    });
  });
});
