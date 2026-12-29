import { GUARDS_METADATA } from '@nestjs/common/constants';

import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { QuestionsController } from './questions.controller';

const guardsOf = (method: keyof QuestionsController) =>
  Reflect.getMetadata(
    GUARDS_METADATA,
    QuestionsController.prototype[method],
  ) as unknown[];

describe('QuestionsController guards', () => {
  it('lets a personal API key list', () => {
    expect(guardsOf('list')).toEqual([JwtOrApiKeyGuard]);
  });

  it.each(['resolve', 'remove', 'removeCard', 'saveAsContext'] as const)(
    '%s stays browser-session only',
    (method) => {
      expect(guardsOf(method)).toEqual([JwtGuard]);
    },
  );

  it('has no class-level guard', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, QuestionsController),
    ).toBeUndefined();
  });
});
