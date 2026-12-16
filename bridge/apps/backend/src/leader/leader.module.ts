import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { LeaderMiddleware } from './leader.middleware';
import { LeaderService } from './leader.service';
import { SiteLeader } from './site-leader.entity';

@Module({
  imports: [TypeOrmModule.forFeature([SiteLeader])],
  providers: [LeaderService, LeaderMiddleware],
  exports: [LeaderService],
})
export class LeaderModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LeaderMiddleware).forRoutes('*');
  }
}
