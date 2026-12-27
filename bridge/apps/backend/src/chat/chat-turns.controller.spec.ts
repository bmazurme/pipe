import { HttpStatus } from '@nestjs/common';

import { ChatTurnsController } from './chat-turns.controller';

function controllerWith(deps: object): ChatTurnsController {
  return Object.assign(
    Object.create(ChatTurnsController.prototype),
    deps,
  ) as ChatTurnsController;
}

describe('ChatTurnsController claim', () => {
  const res = () => {
    const r = {
      status: jest.fn().mockReturnThis(),
      end: jest.fn(),
      json: jest.fn(),
    };
    return r;
  };

  it('answers 204 and skips the chat service when the worker may not take a turn', async () => {
    const chatService = { claim: jest.fn() };
    const controller = controllerWith({
      chatService,
      workersService: { mayTakeChatTurn: jest.fn().mockResolvedValue(false) },
    });
    const r = res();

    await controller.claim({ id: 1, workerId: 7 }, r as never);

    expect(chatService.claim).not.toHaveBeenCalled();
    expect(r.status).toHaveBeenCalledWith(HttpStatus.NO_CONTENT);
  });

  it('fails the turn and rethrows when credentials cannot be resolved', async () => {
    const error = new Error('no token');
    const chatService = {
      claim: jest.fn().mockResolvedValue({
        chat: { id: 2, model: 'sonnet', contextText: null },
        message: { id: 3 },
        history: [],
      }),
      failTurn: jest.fn().mockResolvedValue(undefined),
    };
    const controller = controllerWith({
      chatService,
      workersService: {},
      runCredentials: { resolve: jest.fn().mockRejectedValue(error) },
    });

    await expect(controller.claim({ id: 1 }, res() as never)).rejects.toBe(
      error,
    );
    expect(chatService.failTurn).toHaveBeenCalledWith(
      3,
      1,
      expect.stringContaining('no token'),
    );
  });

  it('returns the claimed turn payload', async () => {
    const chatService = {
      claim: jest.fn().mockResolvedValue({
        chat: { id: 2, model: 'sonnet', contextText: 'ctx' },
        message: { id: 3 },
        history: [],
      }),
    };
    const controller = controllerWith({
      chatService,
      workersService: {},
      runCredentials: {
        resolve: jest
          .fn()
          .mockResolvedValue({ claudeToken: 'tok', provider: null }),
      },
    });
    const r = res();

    await controller.claim({ id: 1 }, r as never);

    expect(r.json).toHaveBeenCalledWith({
      messageId: 3,
      chatId: 2,
      model: 'sonnet',
      provider: null,
      claudeToken: 'tok',
      context: 'ctx',
      history: [],
      toolless: false,
    });
  });

  it('puts a Codex turn back to pending when its sign-in was taken by another claim, and hands it out with the lease otherwise', async () => {
    const claimedTurn = {
      chat: { id: 2, model: 'codex', contextText: null },
      message: { id: 3 },
      history: [],
    };
    const chatService = {
      claim: jest.fn().mockResolvedValue(claimedTurn),
      returnToPending: jest.fn().mockResolvedValue(undefined),
    };
    const resolve = jest
      .fn()
      .mockResolvedValueOnce({ claudeToken: null, provider: null, codex: null })
      .mockResolvedValueOnce({
        claudeToken: null,
        provider: null,
        codex: { credentialId: 1, leaseToken: 't', authJson: '{}' },
      });
    const controller = controllerWith({
      chatService,
      workersService: {},
      runCredentials: { resolve },
    });
    const busy = res();

    await controller.claim({ id: 1 }, busy as never);
    expect(chatService.returnToPending).toHaveBeenCalledWith(3);
    expect(busy.status).toHaveBeenCalledWith(HttpStatus.NO_CONTENT);
    expect(resolve.mock.calls[0][4]).toMatchObject({ holder: 'chat turn 3' });

    const ok = res();

    await controller.claim({ id: 1 }, ok as never);
    expect(ok.json).toHaveBeenCalledWith(
      expect.objectContaining({
        codex: { credentialId: 1, leaseToken: 't', authJson: '{}' },
      }),
    );
  });

  it('marks a turn of a router chat as toolless', async () => {
    const chatService = {
      claim: jest.fn().mockResolvedValue({
        chat: { id: 2, model: 'haiku', contextText: null, purpose: 'router' },
        message: { id: 3 },
        history: [],
      }),
    };
    const controller = controllerWith({
      chatService,
      workersService: {},
      runCredentials: {
        resolve: jest
          .fn()
          .mockResolvedValue({ claudeToken: 'tok', provider: null }),
      },
    });
    const r = res();

    await controller.claim({ id: 1 }, r as never);

    expect(r.json).toHaveBeenCalledWith(
      expect.objectContaining({ toolless: true }),
    );
  });

  it.each([
    ['habr', true],
    ['vector', true],
    ['income', true],
    ['something-else', false],
  ])(
    'a chat with the purpose %s is toolless: %s',
    async (purpose, toolless) => {
      const chatService = {
        claim: jest.fn().mockResolvedValue({
          chat: { id: 2, model: 'haiku', contextText: null, purpose },
          message: { id: 3 },
          history: [],
        }),
      };
      const controller = controllerWith({
        chatService,
        workersService: {},
        runCredentials: {
          resolve: jest
            .fn()
            .mockResolvedValue({ claudeToken: 'tok', provider: null }),
        },
      });
      const r = res();

      await controller.claim({ id: 1 }, r as never);

      expect(r.json).toHaveBeenCalledWith(
        expect.objectContaining({ toolless }),
      );
    },
  );

  it("passes a managed worker's capabilities to the claim, and hands the chat's requiredCapability back to it", async () => {
    const claimArgs: unknown[][] = [];
    const chatService = {
      claim: jest.fn((...args: unknown[]) => {
        claimArgs.push(args);
        return Promise.resolve({
          chat: {
            id: 2,
            model: 'sonnet',
            contextText: null,
            requiredCapability: 'fusion',
          },
          message: { id: 3 },
          history: [],
        });
      }),
    };
    const workersService = {
      mayTakeChatTurn: jest.fn().mockResolvedValue(true),
      findById: jest.fn().mockResolvedValue({
        id: 9,
        version: '0.4.0',
        capabilities: ['fusion'],
      }),
    };
    const controller = controllerWith({
      chatService,
      workersService,
      runCredentials: {
        resolve: jest.fn().mockResolvedValue({
          claudeToken: 'tok',
          provider: null,
          codex: null,
        }),
      },
    });
    const r = {
      status: jest.fn().mockReturnThis(),
      end: jest.fn(),
      json: jest.fn(),
    };

    await controller.claim({ id: 1, workerId: 9 }, r as never);

    expect(claimArgs[0][1]).toEqual({
      id: 9,
      version: '0.4.0',
      capabilities: ['fusion'],
    });
    expect(r.json).toHaveBeenCalledWith(
      expect.objectContaining({ requiredCapability: 'fusion' }),
    );
  });
});

describe('ChatTurnsController claim — the system snapshot (A11)', () => {
  const setup = (
    over: {
      purpose?: string | null;
      facts?: string | null;
      history?: Array<{ role: string; content: string }>;
    } = {},
  ) => {
    const chatService = {
      claim: jest.fn().mockResolvedValue({
        chat: {
          id: 2,
          model: 'sonnet',
          contextText: 'ctx',
          purpose: over.purpose ?? null,
        },
        message: { id: 3 },
        history: over.history ?? [{ role: 'user', content: 'что сломалось?' }],
      }),
    };
    const systemFacts = {
      forMessage: jest
        .fn()
        .mockResolvedValue(over.facts === undefined ? 'SNAPSHOT' : over.facts),
    };
    const controller = controllerWith({
      chatService,
      workersService: {},
      systemFacts,
      runCredentials: {
        resolve: jest
          .fn()
          .mockResolvedValue({ claudeToken: null, provider: null }),
      },
    });
    const r = {
      status: jest.fn().mockReturnThis(),
      end: jest.fn(),
      json: jest.fn(),
    };

    return { controller, systemFacts, r };
  };

  it('puts the snapshot after the chat context, for the last thing the user said', async () => {
    const { controller, systemFacts, r } = setup({
      history: [
        { role: 'user', content: 'привет' },
        { role: 'assistant', content: 'здравствуйте' },
        { role: 'user', content: 'что сломалось?' },
      ],
    });

    await controller.claim({ id: 1 }, r as never);

    expect(systemFacts.forMessage).toHaveBeenCalledWith(1, 'что сломалось?');
    expect(r.json).toHaveBeenCalledWith(
      expect.objectContaining({ context: 'ctx\n\nSNAPSHOT' }),
    );
  });

  it('is the whole context when the chat had none', async () => {
    const { controller, r } = setup();

    (
      controller as unknown as { chatService: { claim: jest.Mock } }
    ).chatService.claim.mockResolvedValue({
      chat: { id: 2, model: 'sonnet', contextText: null, purpose: null },
      message: { id: 3 },
      history: [{ role: 'user', content: 'что сломалось?' }],
    });
    await controller.claim({ id: 1 }, r as never);

    expect(r.json).toHaveBeenCalledWith(
      expect.objectContaining({ context: 'SNAPSHOT' }),
    );
  });

  it('leaves the context as it was when the message is not about the system', async () => {
    const { controller, r } = setup({ facts: null });

    await controller.claim({ id: 1 }, r as never);

    expect(r.json).toHaveBeenCalledWith(
      expect.objectContaining({ context: 'ctx' }),
    );
  });

  it("never gives the router's internal questions a snapshot", async () => {
    const { controller, systemFacts, r } = setup({ purpose: 'router' });

    await controller.claim({ id: 1 }, r as never);

    expect(systemFacts.forMessage).not.toHaveBeenCalled();
    expect(r.json).toHaveBeenCalledWith(
      expect.objectContaining({ context: 'ctx' }),
    );
  });
});
