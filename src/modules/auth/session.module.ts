import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';

import { UsersModule } from '@/modules/users/users.module';

import { RefreshSession } from './entities/refresh-session.entity';
import { AccessTokenGuard } from './guards/access-token.guard';
import { AuthAuditService } from './services/auth-audit.service';
import { CookieService } from './services/cookie.service';
import { RefreshSessionService } from './services/refresh-session.service';
import { SessionService } from './services/session.service';
import { TokenService } from './services/token.service';

/**
 * Token verification and the access-token guard. Kept apart from `AuthModule`
 * so that feature modules (e.g. RBAC) can authenticate routes without a cycle.
 */
@Module({
  imports: [
    UsersModule,
    JwtModule.register({}),
    TypeOrmModule.forFeature([RefreshSession]),
  ],
  providers: [
    AuthAuditService,
    TokenService,
    CookieService,
    RefreshSessionService,
    SessionService,
    AccessTokenGuard,
  ],
  exports: [
    AuthAuditService,
    TokenService,
    CookieService,
    RefreshSessionService,
    SessionService,
    AccessTokenGuard,
  ],
})
export class SessionModule {}
