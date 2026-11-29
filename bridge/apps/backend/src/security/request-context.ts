import { AsyncLocalStorage } from 'node:async_hooks';

import type { NextFunction, Request, Response } from 'express';

// Where the request in flight came from, so an event recorded deep inside a service carries the address and the browser without every
// method being handed them. Express's req.ip is the real client address when TRUST_PROXY is set (main.ts).
export interface RequestOrigin {
  ip: string | null;
  userAgent: string | null;
}

const storage = new AsyncLocalStorage<RequestOrigin>();

export function requestContext(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const agent = req.headers['user-agent'];

  storage.run(
    {
      ip: req.ip ?? null,
      userAgent: typeof agent === 'string' ? agent.slice(0, 255) : null,
    },
    next,
  );
}

export const currentOrigin = (): RequestOrigin | undefined =>
  storage.getStore();
