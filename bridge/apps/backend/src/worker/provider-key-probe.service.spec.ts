import { ProviderCredentialsService } from './provider-credentials.service';

const NOW = new Date('2026-12-18T12:00:00Z');

const key = (id: number, extra: object = {}) => ({
  id,
  userId: 7,
  provider: 'gpt',
  name: `key-${id}`,
  apiKey: `sk-${id}`,
  baseUrl: null,
  model: null,
  route: 'auto',
  authScheme: 'bearer',
  extraHeaders: null,
  timeoutSec: null,
  allowedWorkerIds: null,
  probedAt: null,
  probeClaimedAt: null,
  ...extra,
});

function setup(rows: object[]) {
  const repository = {
    find: jest.fn().mockResolvedValue(rows),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const service = new ProviderCredentialsService(repository as never);

  return { repository, service };
}

describe('ProviderCredentialsService key probes', () => {
  it('hands out the keys that are due, at most three, and marks them as handed out', async () => {
    const { repository, service } = setup([1, 2, 3, 4].map((id) => key(id)));

    const due = await service.dueProbes(7, 5, NOW);

    expect(due.map((target) => target.id)).toEqual([1, 2, 3]);
    expect(due[0]).toEqual(
      expect.objectContaining({
        apiKey: 'sk-1',
        provider: 'gpt',
        route: 'auto',
      }),
    );
    expect(repository.update).toHaveBeenCalledWith([1, 2, 3], {
      probeClaimedAt: NOW,
    });
  });

  it('skips a key probed lately, one just handed out, and one limited to other workers', async () => {
    const { repository, service } = setup([
      key(1, { probedAt: new Date(NOW.getTime() - 3_600_000) }),
      key(2, { probeClaimedAt: new Date(NOW.getTime() - 60_000) }),
      key(3, { allowedWorkerIds: [9] }),
      key(4, { allowedWorkerIds: [5] }),
      key(5),
    ]);

    const due = await service.dueProbes(7, 5, NOW);

    expect(due.map((target) => target.id)).toEqual([4, 5]);
    expect(repository.update).toHaveBeenCalledWith([4, 5], {
      probeClaimedAt: NOW,
    });
  });

  it('does not touch the table when nothing is due', async () => {
    const { repository, service } = setup([
      key(1, { probedAt: new Date(NOW.getTime() - 3_600_000) }),
    ]);

    expect(await service.dueProbes(7, 5, NOW)).toEqual([]);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('records what the provider said, for this account only, and clears the claim', async () => {
    const { repository, service } = setup([]);

    await service.recordProbe(3, 7, { status: 'auth', note: ' 401 ' }, NOW);

    expect(repository.update).toHaveBeenCalledWith(
      { id: 3, userId: 7 },
      {
        probedAt: NOW,
        probeClaimedAt: null,
        probeStatus: 'auth',
        probeNote: '401',
      },
    );
  });
});
