import {
  Global,
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { TelegramModule } from '../telegram/telegram.module';
import { SecurityEvent } from './entities/security-event.entity';
import { requestContext } from './request-context';
import { SecurityController } from './security.controller';
import { SecurityEventsService } from './security-events.service';

// Global so a service anywhere can write to the journal without importing this module (and so watching never creates an import cycle).
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([SecurityEvent]),
    AuthModule,
    TelegramModule,
  ],
  controllers: [SecurityController],
  providers: [SecurityEventsService],
  exports: [SecurityEventsService],
})
export class SecurityModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Every route. Express 5 (Nest 11) wants a named wildcard; `{*splat}` also matches the bare root, which a plain `*splat` would not.
    consumer
      .apply(requestContext)
      .forRoutes({ path: '{*splat}', method: RequestMethod.ALL });
  }
}
