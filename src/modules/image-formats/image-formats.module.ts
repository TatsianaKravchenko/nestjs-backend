import { Module } from '@nestjs/common';

import { ConfigService } from '@/core/config/config.service';
import { AuthModule } from '@/modules/auth/auth.module';
import { CsrfGuard } from '@/modules/auth/guards/csrf.guard';
import { SessionModule } from '@/modules/auth/session.module';
import { RbacModule } from '@/modules/rbac/rbac.module';
import { TransformationsModule } from '@/modules/transformations/transformations.module';
import { poolSize } from '@/modules/transformations/utils/pool-size';

import { ImageConvertController } from './controllers/image-convert.controller';
import { ImageConvertersService } from './services/image-converters.service';
import { createSvgWorkerPool, SVG_WORKER_POOL } from './utils/svg-worker-pool';

/** `POST /images/convert`, `GET /images/convert/formats`: PNG, JPEG and SVG conversions. */
@Module({
  imports: [TransformationsModule, SessionModule, RbacModule, AuthModule],
  controllers: [ImageConvertController],
  providers: [
    ImageConvertersService,
    CsrfGuard,
    {
      // Terminated by Nest on shutdown (`onModuleDestroy`).
      provide: SVG_WORKER_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        createSvgWorkerPool(poolSize(config.get('TRANSFORM_WORKER_POOL_SIZE'))),
    },
  ],
})
export class ImageFormatsModule {}
