import { ProviderCredentialsService } from './provider-credentials.service';

const NOW = new Date('2026-12-18T12:00:00Z');

interface KeyRow {
  id: number;
  allowedWorkerIds: number[] | null;
  probedAt: Date | null;
  probeClaimedAt: Date | null;
  [field: string]: unknown;
}

const key = (id: number, extra: Partial<KeyRow> = {}): KeyRow => ({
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

// The claim runs in SQL and returns ids only; the mock plays the database by applying the same rule to the rows.
function setup(rows: KeyRow[]) {
  const repository = {
    query: jest.fn(
      (
        _sql: string,
        params: [number, Date, Date, Date, number | null, number],
      ) => {
        const [, , claimBefore, probedBefore, workerId, limit] = params;
        const ids = rows
          .filter(
            (row) =>
              (row.probeClaimedAt === null ||
                row.probeClaimedAt <= claimBefore) &&
              (row.probedAt === null || row.probedAt <= probedBefore) &&
              (row.allowedWorkerIds === null ||
                (workerId !== null && row.allowedWorkerIds.includes(workerId))),
          )
          .slice(0, limit)
          .map((row) => ({ id: row.id }));

        return Promise.resolve([ids, ids.length]);
      },
    ),
    findBy: jest.fn((where: { id: { _value: number[] } }) =>
      Promise.resolve(rows.filter((row) => where.id._value.includes(row.id))),
    ),
    find: jest.fn(),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const service = new ProviderCredentialsService(repository as never);

  return { repository, service };
}

describe('ProviderCredentialsService key probes', () => {
  it('hands out the keys that are due, at most three, and claims them in one statement', async () => {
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
    expect(repository.query).toHaveBeenCalledTimes(1);
    const [sql, params] = repository.query.mock.calls[0];

    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('RETURNING id');
    expect(params[0]).toBe(7);
    expect(params[1]).toBe(NOW);
    expect(repository.find).not.toHaveBeenCalled();
  });

  it('skips a key probed lately, one just handed out, and one limited to other workers', async () => {
    const { service } = setup([
      key(1, { probedAt: new Date(NOW.getTime() - 3_600_000) }),
      key(2, { probeClaimedAt: new Date(NOW.getTime() - 60_000) }),
      key(3, { allowedWorkerIds: [9] }),
      key(4, { allowedWorkerIds: [5] }),
      key(5),
    ]);

    const due = await service.dueProbes(7, 5, NOW);

    expect(due.map((target) => target.id)).toEqual([4, 5]);
  });

  it('offers a worker-limited key to nobody when the caller has no worker id', async () => {
    const { service } = setup([key(1, { allowedWorkerIds: [5] }), key(2)]);

    expect(
      (await service.dueProbes(7, undefined, NOW)).map((t) => t.id),
    ).toEqual([2]);
  });

  it('loads and decrypts nothing when no key is due', async () => {
    const { repository, service } = setup([
      key(1, { probedAt: new Date(NOW.getTime() - 3_600_000) }),
    ]);

    expect(await service.dueProbes(7, 5, NOW)).toEqual([]);
    expect(repository.query).toHaveBeenCalledTimes(1);
    expect(repository.find).not.toHaveBeenCalled();
    expect(repository.findBy).not.toHaveBeenCalled();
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
