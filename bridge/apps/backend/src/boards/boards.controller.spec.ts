import { JwtGuard } from '../auth/guards/jwt.guard';
import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';

import { BoardsAgentController, BoardsController } from './boards.controller';
import { BoardsService } from './boards.service';
import { BoardReportDto, UpdateResultDto } from './dto/boards.dto';

describe('BoardsAgentController', () => {
  const user = { id: 7 };
  let service: {
    recordReport: jest.Mock;
    pendingFor: jest.Mock;
    workerPendingFor: jest.Mock;
    recordResult: jest.Mock;
  };
  let controller: BoardsAgentController;

  beforeEach(() => {
    service = {
      recordReport: jest.fn().mockResolvedValue(undefined),
      pendingFor: jest.fn().mockResolvedValue(null),
      workerPendingFor: jest.fn().mockResolvedValue(null),
      recordResult: jest.fn().mockResolvedValue(undefined),
    };
    controller = new BoardsAgentController(
      service as unknown as BoardsService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });

  describe('pending', () => {
    it.each([undefined, '', 'bad host!', '-leading-dash', 'a'.repeat(100)])(
      'answers nothing for host %p without asking the service',
      async (host) => {
        const res = await controller.pending(host as string, user);

        expect(res).toEqual({ update: null, workerUpdate: null });
        expect(service.pendingFor).not.toHaveBeenCalled();
        expect(service.workerPendingFor).not.toHaveBeenCalled();
      },
    );

    it('answers nothing when nothing is pending', async () => {
      const res = await controller.pending('pi-1', user);

      expect(service.pendingFor).toHaveBeenCalledWith(7, 'pi-1');
      expect(res).toEqual({ update: null, workerUpdate: null });
    });

    it('hands the board only id, sha and repoPaths of the pending decision', async () => {
      service.pendingFor.mockResolvedValue({
        id: 3,
        sha: 'a'.repeat(40),
        repoPaths: ['infra/x.sh'],
        userId: 7,
        host: 'pi-1',
        status: 'pending',
        source: 'telegram',
        createdAt: new Date(),
        message: 'secret',
      });

      const res = await controller.pending('pi-1', user);

      expect(res).toEqual({
        update: { id: 3, sha: 'a'.repeat(40), repoPaths: ['infra/x.sh'] },
        workerUpdate: null,
      });
    });

    it('hands the board only the id of a decision to update its worker', async () => {
      service.workerPendingFor.mockResolvedValue({
        id: 9,
        kind: 'worker',
        userId: 7,
        host: 'pi-1',
        sha: 'a'.repeat(40),
        message: 'secret',
      });

      expect(await controller.pending('pi-1', user)).toEqual({
        update: null,
        workerUpdate: { id: 9 },
      });
      expect(service.workerPendingFor).toHaveBeenCalledWith(7, 'pi-1');
    });
  });

  it('records a report for the authenticated user, not one named in the body', async () => {
    const dto = {
      host: 'pi-1',
      mainSha: 'b'.repeat(40),
      userId: 99,
    } as unknown as BoardReportDto;

    await controller.report(dto, user);

    expect(service.recordReport).toHaveBeenCalledWith(7, dto);
  });

  it('records a result for the authenticated user, not one named in the body', async () => {
    const dto = {
      ok: false,
      message: 'boom',
      userId: 99,
    } as unknown as UpdateResultDto;

    await controller.result(5, dto, user);

    expect(service.recordResult).toHaveBeenCalledWith(7, 5, false, 'boom');
  });
});

describe('Boards controllers access', () => {
  it('guards the agent routes with JwtOrApiKeyGuard and OwnerGuard', () => {
    expect(Reflect.getMetadata('__guards__', BoardsAgentController)).toEqual([
      JwtOrApiKeyGuard,
      OwnerGuard,
    ]);
  });

  it('guards the page routes with JwtGuard and OwnerGuard', () => {
    expect(Reflect.getMetadata('__guards__', BoardsController)).toEqual([
      JwtGuard,
      OwnerGuard,
    ]);
  });
});

describe('BoardsAgentController ups', () => {
  it("records the UPS report for the owner's account", async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const controller = new BoardsAgentController(
      {} as never,
      {} as never,
      {} as never,
      { record } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const dto = { host: 'ubuntu-blue', status: 'OL CHRG' };

    await controller.upsReport(dto as never, { id: 7 });

    expect(record).toHaveBeenCalledWith(7, dto);
  });
});

describe('BoardsAgentController router', () => {
  const make = (router: object) =>
    new BoardsAgentController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      router as never,
      {} as never,
      {} as never,
      {} as never,
    );

  it("records the router's report and answers with the reboot waiting for the agent", async () => {
    const record = jest.fn().mockResolvedValue({ rebootRequestId: 5 });
    const dto = { host: 'asus', reachable: true, sshOk: true };

    await expect(
      make({ record }).routerReport(dto as never, { id: 7 }),
    ).resolves.toEqual({ rebootRequestId: 5 });
    expect(record).toHaveBeenCalledWith(7, dto);
  });

  it("passes the verdict on a reboot to the service, for the owner's account", async () => {
    const finish = jest.fn().mockResolvedValue(undefined);
    const dto = { ok: true, detail: 'x' };

    await make({ finish }).routerRebootResult(5, dto as never, { id: 7 });

    expect(finish).toHaveBeenCalledWith(7, 5, dto);
  });
});

describe('BoardsAgentController cloud', () => {
  it("records the cloud VM's report for the signed-in owner and answers 204", async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const controller = new BoardsAgentController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { record } as never,
      {} as never,
      {} as never,
    );
    const dto = { host: 'yc-vm', uptimeSec: 100 };

    await expect(
      controller.cloudReport(dto as never, { id: 7 }),
    ).resolves.toBeUndefined();
    expect(record).toHaveBeenCalledWith(7, dto);
    expect(
      Reflect.getMetadata(
        '__httpCode__',
        BoardsAgentController.prototype.cloudReport,
      ),
    ).toBe(204);
  });
});

describe('BoardsAgentController restore drill', () => {
  it("records a drill's report for the calling account", async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const controller = new BoardsAgentController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { record } as never,
      {} as never,
    );
    const dto = { host: 'mac', ok: true };

    await controller.restoreDrill(dto as never, { id: 7 });

    expect(record).toHaveBeenCalledWith(7, dto);
  });
});

describe('BoardsAgentController alert', () => {
  const make = (notify?: object) =>
    new BoardsAgentController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      notify as never,
    );

  it("relays a board's alert through bridge's own notifications, named after the board", async () => {
    const send = jest.fn().mockResolvedValue(true);

    await expect(
      make({ send }).alert({ host: 'ubuntu-red', text: '  backup failed \n' }),
    ).resolves.toEqual({ delivered: true });
    expect(send).toHaveBeenCalledWith('📟 ubuntu-red: backup failed', {
      urgent: false,
    });
  });

  it('passes «urgent» on, and says when it was not delivered', async () => {
    const send = jest.fn().mockResolvedValue(false);

    await expect(
      make({ send }).alert({
        host: 'ubuntu-blue',
        text: 'the leader does not answer',
        urgent: true,
      }),
    ).resolves.toEqual({ delivered: false });
    expect(send).toHaveBeenCalledWith(
      '📟 ubuntu-blue: the leader does not answer',
      { urgent: true },
    );
  });

  it('answers «not delivered» when there are no notifications at all', async () => {
    await expect(make().alert({ host: 'h', text: 'x' })).resolves.toEqual({
      delivered: false,
    });
  });
});

describe('BoardsAgentController rehearsal', () => {
  it("records a rehearsal's report for the calling account and answers 204", async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const controller = new BoardsAgentController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { record } as never,
    );
    const dto = {
      host: 'mac',
      ok: false,
      leader: 'pi',
      direction: 'to-vm',
      checks: [],
    };

    await expect(
      controller.rehearsal(dto as never, { id: 7 }),
    ).resolves.toBeUndefined();
    expect(record).toHaveBeenCalledWith(7, dto);
    expect(
      Reflect.getMetadata(
        '__httpCode__',
        BoardsAgentController.prototype.rehearsal,
      ),
    ).toBe(204);
  });
});
