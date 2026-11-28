import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { API_KEY_PREFIX } from '../api-keys.service';
import { WORKER_KEY_PREFIX } from '../worker-keys.service';
import { JwtOrApiKeyGuard } from './jwt-or-api-key.guard';

function contextWithHeaders(headers: Record<string, string>): ExecutionContext {
  const request = { headers };

  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
}

describe('JwtOrApiKeyGuard', () => {
  let jwtGuard: { canActivate: jest.Mock };
  let apiKeysService: { validate: jest.Mock };
  let workerKeysService: { validate: jest.Mock };
  let reflector: { getAllAndOverride: jest.Mock };
  let guard: JwtOrApiKeyGuard;

  beforeEach(() => {
    jwtGuard = { canActivate: jest.fn() };
    apiKeysService = { validate: jest.fn() };
    workerKeysService = { validate: jest.fn() };
    reflector = { getAllAndOverride: jest.fn().mockReturnValue(false) };
    guard = new JwtOrApiKeyGuard(
      jwtGuard as never,
      apiKeysService as never,
      workerKeysService as never,
      reflector as unknown as Reflector,
    );
  });

  describe('a worker key', () => {
    const workerContext = (key: string) => {
      const request: { headers: Record<string, string>; user?: unknown } = {
        headers: { authorization: `Bearer ${key}` },
      };
      const context = {
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => undefined,
        getClass: () => undefined,
      } as unknown as ExecutionContext;

      return { request, context };
    };

    it('is refused on a route not marked for workers — before any lookup', async () => {
      const { context } = workerContext(`${WORKER_KEY_PREFIX}abc`);

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(workerKeysService.validate).not.toHaveBeenCalled();
      expect(jwtGuard.canActivate).not.toHaveBeenCalled();
    });

    it('is accepted on a worker route and says which worker is calling', async () => {
      reflector.getAllAndOverride.mockReturnValue(true);
      workerKeysService.validate.mockResolvedValue({ userId: 42, workerId: 7 });
      const { request, context } = workerContext(`${WORKER_KEY_PREFIX}abc`);

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toEqual({ id: 42, workerId: 7 });
    });

    it('is rejected as unauthorised when the key matches no worker (deleted or never enrolled)', async () => {
      reflector.getAllAndOverride.mockReturnValue(true);
      workerKeysService.validate.mockResolvedValue(null);
      const { context } = workerContext(`${WORKER_KEY_PREFIX}gone`);

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('does not change how a personal API key is handled', async () => {
      apiKeysService.validate.mockResolvedValue({ userId: 1 });
      const request = { headers: { 'x-api-key': `${API_KEY_PREFIX}k` } };
      const context = {
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext;

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(workerKeysService.validate).not.toHaveBeenCalled();
    });
  });

  describe('a boards-scoped API key', () => {
    const boardsContext = () => {
      const request: { headers: Record<string, string>; user?: unknown } = {
        headers: { 'x-api-key': `${API_KEY_PREFIX}k` },
      };
      const context = {
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => undefined,
        getClass: () => undefined,
      } as unknown as ExecutionContext;

      return { request, context };
    };

    it('is refused on a route not marked for the board agent', async () => {
      apiKeysService.validate.mockResolvedValue({ userId: 5, scope: 'boards' });
      const { context } = boardsContext();

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('is accepted on a route marked for the board agent', async () => {
      apiKeysService.validate.mockResolvedValue({ userId: 5, scope: 'boards' });
      reflector.getAllAndOverride.mockReturnValue(true);
      const { request, context } = boardsContext();

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toEqual({ id: 5 });
    });

    it('leaves a key with no scope working on any route', async () => {
      apiKeysService.validate.mockResolvedValue({ userId: 5, scope: null });
      const { context } = boardsContext();

      await expect(guard.canActivate(context)).resolves.toBe(true);
    });
  });

  describe('a readonly or reports-sync API key (S5)', () => {
    const scoped = (method: string, path: string) => {
      const request: {
        headers: Record<string, string>;
        method: string;
        originalUrl: string;
        user?: unknown;
      } = {
        headers: { 'x-api-key': `${API_KEY_PREFIX}k` },
        method,
        originalUrl: path,
      };
      const context = {
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => undefined,
        getClass: () => undefined,
      } as unknown as ExecutionContext;

      return { request, context };
    };

    it('a readonly key reads', async () => {
      apiKeysService.validate.mockResolvedValue({
        userId: 5,
        scope: 'readonly',
      });
      const { request, context } = scoped('GET', '/api/v1/worker/jobs?x=1');

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.user).toEqual({ id: 5 });
    });

    it('a readonly key cannot write', async () => {
      apiKeysService.validate.mockResolvedValue({
        userId: 5,
        scope: 'readonly',
      });
      const { request, context } = scoped('DELETE', '/api/v1/storage/3');

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(request.user).toBeUndefined();
    });

    it('a readonly key is refused where the route hands out secrets (machine-only)', async () => {
      apiKeysService.validate.mockResolvedValue({
        userId: 5,
        scope: 'readonly',
      });
      reflector.getAllAndOverride.mockReturnValue(true);
      const { context } = scoped('GET', '/api/v1/worker/me/config');

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('a reports-sync key reaches Storage and nothing else', async () => {
      apiKeysService.validate.mockResolvedValue({
        userId: 5,
        scope: 'reports-sync',
      });

      await expect(
        guard.canActivate(scoped('POST', '/api/v1/storage').context),
      ).resolves.toBe(true);
      await expect(
        guard.canActivate(scoped('GET', '/api/v1/secrets').context),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  it('delegates to JwtGuard when no API key is present, leaving it unaffected', async () => {
    jwtGuard.canActivate.mockResolvedValue(true);
    const context = contextWithHeaders({
      authorization: 'Bearer some.jwt.token',
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(jwtGuard.canActivate).toHaveBeenCalledWith(context);
    expect(apiKeysService.validate).not.toHaveBeenCalled();
  });

  it('propagates a JwtGuard rejection when there is no API key to fall back to', async () => {
    jwtGuard.canActivate.mockRejectedValue(new UnauthorizedException());
    const context = contextWithHeaders({
      authorization: 'Bearer bad.jwt.token',
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('authenticates via X-Api-Key header without touching JwtGuard', async () => {
    apiKeysService.validate.mockResolvedValue({ userId: 42 });
    const request = { headers: { 'x-api-key': `${API_KEY_PREFIX}real-key` } };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(jwtGuard.canActivate).not.toHaveBeenCalled();
    expect((request as { user?: unknown }).user).toEqual({ id: 42 });
  });

  it('authenticates via an Authorization: Bearer header carrying an API key', async () => {
    apiKeysService.validate.mockResolvedValue({ userId: 42 });
    const context = contextWithHeaders({
      authorization: `Bearer ${API_KEY_PREFIX}real-key`,
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(apiKeysService.validate).toHaveBeenCalledWith(
      `${API_KEY_PREFIX}real-key`,
      null,
    );
  });

  describe('the security journal (S10)', () => {
    const journalled = () => {
      const security = { record: jest.fn() };
      const guard = new JwtOrApiKeyGuard(
        jwtGuard as never,
        apiKeysService as never,
        workerKeysService as never,
        reflector as unknown as Reflector,
        security as never,
      );

      return { guard, security };
    };

    it('passes the caller’s address to the key check', async () => {
      apiKeysService.validate.mockResolvedValue({ userId: 42 });
      const { guard } = journalled();
      const request = {
        headers: { 'x-api-key': `${API_KEY_PREFIX}real-key` },
        ip: '203.0.113.7',
      };

      await guard.canActivate({
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => undefined,
        getClass: () => undefined,
      } as unknown as ExecutionContext);

      expect(apiKeysService.validate).toHaveBeenCalledWith(
        `${API_KEY_PREFIX}real-key`,
        '203.0.113.7',
      );
    });

    it('records a key that does not exist or was revoked — only its first characters', async () => {
      apiKeysService.validate.mockResolvedValue(null);
      const { guard, security } = journalled();

      await expect(
        guard.canActivate(
          contextWithHeaders({
            'x-api-key': `${API_KEY_PREFIX}revoked-key-123456`,
          }),
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(security.record).toHaveBeenCalledWith({
        kind: 'key.rejected',
        subject: 'ключ API',
        detail: 'brk_revo…',
      });
      expect(JSON.stringify(security.record.mock.calls)).not.toContain(
        '123456',
      );
    });

    it('records a worker key that is refused', async () => {
      workerKeysService.validate.mockResolvedValue(null);
      reflector.getAllAndOverride.mockReturnValue(true);
      const { guard, security } = journalled();

      await expect(
        guard.canActivate(
          contextWithHeaders({
            authorization: 'Bearer brw_nonexistent-worker-key',
          }),
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(security.record).toHaveBeenCalledWith({
        kind: 'key.rejected',
        subject: 'ключ воркера',
        detail: 'brw_none…',
      });
    });

    it('records nothing for a key that works', async () => {
      apiKeysService.validate.mockResolvedValue({ userId: 42 });
      const { guard, security } = journalled();

      await guard.canActivate(
        contextWithHeaders({ 'x-api-key': `${API_KEY_PREFIX}good` }),
      );

      expect(security.record).not.toHaveBeenCalled();
    });
  });

  it('rejects an invalid or revoked API key without falling through to JwtGuard', async () => {
    apiKeysService.validate.mockResolvedValue(null);
    const context = contextWithHeaders({
      'x-api-key': `${API_KEY_PREFIX}revoked-key`,
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(jwtGuard.canActivate).not.toHaveBeenCalled();
  });
});

describe('JwtOrApiKeyGuard on a machine-only route', () => {
  const build = (machineOnly: boolean) => {
    const jwtGuard = { canActivate: jest.fn().mockResolvedValue(true) };
    const apiKeysService = {
      validate: jest.fn().mockResolvedValue({ userId: 42 }),
    };
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === 'machineOnly' ? machineOnly : false,
      ),
    };
    const guard = new JwtOrApiKeyGuard(
      jwtGuard as never,
      apiKeysService as never,
      { validate: jest.fn() } as never,
      reflector as unknown as Reflector,
    );

    return { guard, jwtGuard, apiKeysService };
  };

  it('refuses a browser JWT with 403 and never reaches JwtGuard', async () => {
    const { guard, jwtGuard } = build(true);
    const context = contextWithHeaders({ authorization: 'Bearer a.b.c' });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    expect(jwtGuard.canActivate).not.toHaveBeenCalled();
  });

  it('refuses a request with no credentials at all', async () => {
    const { guard } = build(true);

    await expect(guard.canActivate(contextWithHeaders({}))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('still accepts a personal API key', async () => {
    const { guard } = build(true);
    const context = contextWithHeaders({
      'x-api-key': `${API_KEY_PREFIX}real-key`,
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('still lets a JWT through on a route without the decorator', async () => {
    const { guard, jwtGuard } = build(false);
    const context = contextWithHeaders({ authorization: 'Bearer a.b.c' });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(jwtGuard.canActivate).toHaveBeenCalled();
  });
});
