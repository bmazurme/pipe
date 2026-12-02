import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

import { LeaderService } from './leader.service';
import { leaderGate } from './leader-state';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

// Every answer says which site gave it (the watchers read it: who is answering). A superseded site refuses everything that changes state with 503 —
// the clients retry and, once DNS has moved, reach the new leader.
@Injectable()
export class LeaderMiddleware implements NestMiddleware {
  constructor(private readonly leader: LeaderService) {}

  use(request: Request, response: Response, next: NextFunction): void {
    response.setHeader('X-Pipe-Site', this.leader.site());

    if (!leaderGate.allowed() && !SAFE.has(request.method)) {
      response.status(503).json({
        statusCode: 503,
        message: 'This site is no longer the leader; retry in a moment.',
      });

      return;
    }

    next();
  }
}
