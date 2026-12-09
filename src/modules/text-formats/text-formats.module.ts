import { Module } from '@nestjs/common';

import { ConfigService } from '@/core/config/config.service';
import { AuthModule } from '@/modules/auth/auth.module';
import { CsrfGuard } from '@/modules/auth/guards/csrf.guard';
import { SessionModule } from '@/modules/auth/session.module';
import { RbacModule } from '@/modules/rbac/rbac.module';
import { TransformationsModule } from '@/modules/transformations/transformations.module';
import { poolSize } from '@/modules/transformations/utils/pool-size';

import { ConvertController } from './controllers/convert.controller';
import { TextConvertersService } from './services/text-converters.service';
import {
  createTextWorkerPool,
  TEXT_WORKER_POOL,
} from './utils/text-worker-pool';

/** `POST /convert`, `GET /convert/formats`: CSV, JSON, XML and YAML conversions. */
@Module({
  imports: [TransformationsModule, SessionModule, RbacModule, AuthModule],
  controllers: [ConvertController],
  providers: [
    TextConvertersService,
    CsrfGuard,
    {
      // Terminated by Nest on shutdown (`onModuleDestroy`).
      provide: TEXT_WORKER_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        createTextWorkerPool(
          poolSize(config.get('TRANSFORM_WORKER_POOL_SIZE')),
        ),
    },
  ],
})
export class TextFormatsModule {}
