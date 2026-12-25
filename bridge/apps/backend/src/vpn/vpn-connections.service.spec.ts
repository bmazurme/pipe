import { BadRequestException, NotFoundException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Test, TestingModule } from '@nestjs/testing';

import { VpnConnection } from './entities/vpn-connection.entity';
import { VpnConnectionsService } from './vpn-connections.service';

type MockQueryBuilder = {
  update: jest.Mock;
  set: jest.Mock;
  where: jest.Mock;
  execute: jest.Mock;
};

function createMockQueryBuilder(): MockQueryBuilder {
  const qb: Partial<MockQueryBuilder> = {};
  qb.update = jest.fn(() => qb as MockQueryBuilder);
  qb.set = jest.fn(() => qb as MockQueryBuilder);
  qb.where = jest.fn(() => qb as MockQueryBuilder);
  qb.execute = jest.fn(async () => ({ affected: 1 }));
  return qb as MockQueryBuilder;
}

interface MockRepository {
  count: jest.Mock;
  create: jest.Mock;
  save: jest.Mock;
  find: jest.Mock;
  findOneBy: jest.Mock;
  delete: jest.Mock;
  createQueryBuilder: jest.Mock;
  manager: { transaction: jest.Mock };
}

function createMockRepository(): MockRepository {
  const queryBuilder = createMockQueryBuilder();
  return {
    count: jest.fn(),
    create: jest.fn((partial) => partial),
    save: jest.fn(),
    find: jest.fn(),
    findOneBy: jest.fn(),
    delete: jest.fn(),
    createQueryBuilder: jest.fn(() => queryBuilder),
    manager: {
      transaction: jest.fn(async (fn: (manager: unknown) => Promise<void>) => {
        await fn({ createQueryBuilder: () => createMockQueryBuilder() });
      }),
    },
  };
}

describe('VpnConnectionsService', () => {
  let service: VpnConnectionsService;
  let repository: ReturnType<typeof createMockRepository>;
  let queryBuilder: MockQueryBuilder;

  beforeEach(async () => {
    repository = createMockRepository();
    queryBuilder = repository.createQueryBuilder() as MockQueryBuilder;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VpnConnectionsService,
        { provide: getRepositoryToken(VpnConnection), useValue: repository },
      ],
    }).compile();

    service = module.get(VpnConnectionsService);
  });

  describe('create', () => {
    it('marks the first-ever connection active automatically', async () => {
      repository.count!.mockResolvedValue(0);
      repository.save!.mockImplementation((entity) =>
        Promise.resolve({ id: 1, ...entity }),
      );

      const connection = await service.create(
        'primary',
        'https://panel',
        'token',
        '203.0.113.5',
      );

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: true }),
      );
      expect(connection.isActive).toBe(true);
    });

    it('leaves a later connection inactive by default', async () => {
      repository.count!.mockResolvedValue(1);
      repository.save!.mockImplementation((entity) =>
        Promise.resolve({ id: 2, ...entity }),
      );

      await service.create(
        'secondary',
        'https://panel2',
        'token2',
        '203.0.113.6',
      );

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: false }),
      );
    });
  });

  describe('createFromSubscription', () => {
    it('keeps the link, leaves the panel fields empty and takes the server from the link', async () => {
      repository.count!.mockResolvedValue(1);
      repository.save!.mockImplementation((entity) =>
        Promise.resolve({ id: 3, ...entity }),
      );

      const connection = await service.createFromSubscription(
        'PaperVPN',
        'https://api.provider.example/sub/abc',
        '203.0.113.9',
      );

      expect(repository.create).toHaveBeenCalledWith({
        name: 'PaperVPN',
        kind: 'subscription',
        subscriptionUrl: 'https://api.provider.example/sub/abc',
        panelUrl: '',
        panelApiToken: '',
        serverAddress: '203.0.113.9',
        isActive: false,
      });
      expect(connection.id).toBe(3);
    });

    it('is active when it is the first connection ever', async () => {
      repository.count!.mockResolvedValue(0);
      repository.save!.mockImplementation((entity) => Promise.resolve(entity));

      await service.createFromSubscription(
        'A',
        'https://p.example/s',
        '203.0.113.9',
      );

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: true }),
      );
    });
  });

  describe('update of a subscription connection', () => {
    const subscription = () => ({
      id: 4,
      name: 'PaperVPN',
      kind: 'subscription',
      subscriptionUrl: 'https://p.example/sub/old',
      panelUrl: '',
      panelApiToken: '',
      serverAddress: '203.0.113.9',
      isActive: false,
    });

    beforeEach(() => {
      repository.save!.mockImplementation((entity) => Promise.resolve(entity));
    });

    it('changes the link and the server that goes with it', async () => {
      repository.findOneBy!.mockResolvedValue(subscription());

      const result = await service.update(4, {
        subscriptionUrl: 'https://p.example/sub/new',
        serverAddress: '203.0.113.10',
      });

      expect(result).toMatchObject({
        subscriptionUrl: 'https://p.example/sub/new',
        serverAddress: '203.0.113.10',
        panelUrl: '',
      });
    });

    it('keeps the link when only the name changes', async () => {
      repository.findOneBy!.mockResolvedValue(subscription());

      const result = await service.update(4, { name: 'Renamed' });

      expect(result).toMatchObject({
        name: 'Renamed',
        subscriptionUrl: 'https://p.example/sub/old',
      });
    });

    it('refuses panel fields: there is no panel', async () => {
      repository.findOneBy!.mockResolvedValue(subscription());

      await expect(
        service.update(4, { panelUrl: 'https://panel' }),
      ).rejects.toThrow(BadRequestException);
      await expect(service.update(4, { panelApiToken: 't' })).rejects.toThrow(
        BadRequestException,
      );
      expect(repository.save).not.toHaveBeenCalled();
    });

    it('refuses a subscription link on a panel connection', async () => {
      repository.findOneBy!.mockResolvedValue({
        id: 1,
        name: 'NL',
        kind: 'panel',
        panelUrl: 'p',
        panelApiToken: 't',
        serverAddress: 'a',
      });

      await expect(
        service.update(1, { subscriptionUrl: 'https://p.example/sub' }),
      ).rejects.toThrow(BadRequestException);
      expect(repository.save).not.toHaveBeenCalled();
    });
  });

  describe('getActive', () => {
    it('throws when nothing is active', async () => {
      repository.findOneBy!.mockResolvedValue(null);

      // A missing active connection is a 404 now (a client can tell it from a server fault).
      await expect(service.getActive()).rejects.toThrow(NotFoundException);
    });

    it('returns the active connection', async () => {
      repository.findOneBy!.mockResolvedValue({ id: 1, isActive: true });

      await expect(service.getActive()).resolves.toMatchObject({ id: 1 });
      expect(repository.findOneBy).toHaveBeenCalledWith({ isActive: true });
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException for an unknown id', async () => {
      repository.findOneBy!.mockResolvedValue(null);

      await expect(service.findOne(99)).rejects.toThrow(NotFoundException);
    });
  });

  describe('the pool', () => {
    it('puts a connection into the pool and takes it out, leaving the rest as it was', async () => {
      const connection = {
        id: 2,
        name: 'gru',
        standby: false,
        isActive: false,
      };
      repository.findOneBy!.mockResolvedValue(connection);
      repository.save!.mockImplementation((entity) => Promise.resolve(entity));

      expect(await service.update(2, { standby: true })).toMatchObject({
        name: 'gru',
        standby: true,
      });
      expect(await service.update(2, { standby: false })).toMatchObject({
        name: 'gru',
        standby: false,
      });
      expect(await service.update(2, { name: 'gru2' })).toMatchObject({
        standby: false,
      });
    });

    it('lists the pooled connections without the active one', async () => {
      repository.find!.mockResolvedValue([{ id: 2 }]);

      expect(await service.findStandby()).toEqual([{ id: 2 }]);
      expect(repository.find).toHaveBeenCalledWith({
        where: { standby: true, isActive: false },
        order: { id: 'ASC' },
      });
    });
  });

  describe('update', () => {
    it('throws NotFoundException for an unknown id', async () => {
      repository.findOneBy!.mockResolvedValue(null);

      await expect(service.update(99, { name: 'new' })).rejects.toThrow(
        NotFoundException,
      );
    });

    it('updates only the fields provided, leaving the rest untouched', async () => {
      const connection = {
        id: 1,
        name: 'old',
        panelUrl: 'https://old-panel',
        panelApiToken: 'old-token',
        serverAddress: '203.0.113.5',
        isActive: true,
      };
      repository.findOneBy!.mockResolvedValue(connection);
      repository.save!.mockImplementation((entity) => Promise.resolve(entity));

      const result = await service.update(1, { name: 'renamed' });

      expect(result).toMatchObject({
        name: 'renamed',
        panelUrl: 'https://old-panel',
        panelApiToken: 'old-token',
        serverAddress: '203.0.113.5',
      });
    });

    it('overwrites panelUrl/panelApiToken only when a new value is given', async () => {
      const connection = {
        id: 1,
        name: 'old',
        panelUrl: 'https://old-panel',
        panelApiToken: 'old-token',
        serverAddress: '203.0.113.5',
        isActive: true,
      };
      repository.findOneBy!.mockResolvedValue(connection);
      repository.save!.mockImplementation((entity) => Promise.resolve(entity));

      const result = await service.update(1, {
        panelUrl: 'https://new-panel',
        panelApiToken: 'new-token',
      });

      expect(result).toMatchObject({
        name: 'old',
        panelUrl: 'https://new-panel',
        panelApiToken: 'new-token',
      });
    });
  });

  describe('activate', () => {
    it('404s before touching anything if the id does not exist', async () => {
      repository.findOneBy!.mockResolvedValue(null);

      await expect(service.activate(99)).rejects.toThrow(NotFoundException);
      expect(repository.manager.transaction).not.toHaveBeenCalled();
    });

    it('runs the deactivate-then-activate pair inside one transaction', async () => {
      repository.findOneBy!.mockResolvedValue({ id: 2 });

      await service.activate(2);

      expect(repository.manager.transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('remove', () => {
    it('deletes by id', async () => {
      await service.remove(5);
      expect(repository.delete).toHaveBeenCalledWith(5);
    });
  });

  describe('alert claims', () => {
    it('claimFailureAlert wins only while the alert is unset', async () => {
      expect(await service.claimFailureAlert(1)).toBe(true);
      expect(queryBuilder.where).toHaveBeenCalledWith(
        'id = :id AND "failureAlertedAt" IS NULL',
        { id: 1 },
      );

      queryBuilder.execute.mockResolvedValueOnce({ affected: 0 });
      expect(await service.claimFailureAlert(1)).toBe(false);
    });

    it('claimRecovery wins only while the alert is set', async () => {
      expect(await service.claimRecovery(1)).toBe(true);
      expect(queryBuilder.set).toHaveBeenCalledWith({ failureAlertedAt: null });
      expect(queryBuilder.where).toHaveBeenCalledWith(
        'id = :id AND "failureAlertedAt" IS NOT NULL',
        { id: 1 },
      );

      queryBuilder.execute.mockResolvedValueOnce({ affected: 0 });
      expect(await service.claimRecovery(1)).toBe(false);
    });
  });

  describe('unreadable links', () => {
    it('markUnreadable only writes while nothing is marked, so a later failure does not move the start', async () => {
      await service.markUnreadable(3);

      expect(queryBuilder.where).toHaveBeenCalledWith(
        'id = :id AND "unreadableSince" IS NULL',
        { id: 3 },
      );
    });

    it('claimUnreadableAlert asks for a silence older than the given time and an unset alert', async () => {
      expect(await service.claimUnreadableAlert(3, 3_600_000)).toBe(true);

      const [condition, params] = queryBuilder.where.mock.calls.at(-1)!;

      expect(condition).toContain('"unreadableSince" IS NOT NULL');
      expect(condition).toContain('"unreadableAlertedAt" IS NULL');
      expect(condition).toContain('"unreadableSince" <= now()');
      expect(params).toEqual({ id: 3, afterMs: 3_600_000 });

      queryBuilder.execute.mockResolvedValueOnce({ affected: 0 });
      expect(await service.claimUnreadableAlert(3, 3_600_000)).toBe(false);
    });

    it('clearUnreadable writes nothing for a connection that was never marked', async () => {
      repository.findOneBy!.mockResolvedValue({
        id: 3,
        name: 'gru',
        unreadableSince: null,
        unreadableAlertedAt: null,
      });
      queryBuilder.set.mockClear();

      expect(await service.clearUnreadable(3)).toBeNull();
      expect(queryBuilder.set).not.toHaveBeenCalled();
    });

    it('clearUnreadable says whether the owner was told, and clears both marks', async () => {
      repository.findOneBy!.mockResolvedValue({
        id: 3,
        name: 'gru',
        unreadableSince: new Date(),
        unreadableAlertedAt: new Date(),
      });

      expect(await service.clearUnreadable(3)).toEqual({
        name: 'gru',
        wasAlerted: true,
      });
      expect(queryBuilder.set).toHaveBeenCalledWith({
        unreadableSince: null,
        unreadableAlertedAt: null,
      });

      repository.findOneBy!.mockResolvedValue({
        id: 3,
        name: 'gru',
        unreadableSince: new Date(),
        unreadableAlertedAt: null,
      });

      expect(await service.clearUnreadable(3)).toEqual({
        name: 'gru',
        wasAlerted: false,
      });
    });

    it('clearUnreadable finds nothing for a deleted connection', async () => {
      repository.findOneBy!.mockResolvedValue(null);

      expect(await service.clearUnreadable(9)).toBeNull();
    });
  });
});
