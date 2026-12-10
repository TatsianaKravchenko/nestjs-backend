import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { TypeOrmModule } from '@nestjs/typeorm';

import { SessionModule } from '@/modules/auth/session.module';

import { DefaultRoleService } from './default-role.service';
import { Permission } from './entities/permission.entity';
import { PolicyState } from './entities/policy-state.entity';
import { GrantAction } from './entities/grant-action.entity';
import { Grant } from './entities/grant.entity';
import { PermissionAction } from './entities/permission-action.entity';
import { Role } from './entities/role.entity';
import { UserRole } from './entities/user-role.entity';
import { PolicySnapshotService } from './policy-snapshot.service';
import { RbacAdminController } from './rbac-admin.controller';
import { RbacAdminService } from './rbac-admin.service';
import { RbacAuditInterceptor } from './rbac-audit.interceptor';
import { RbacBootstrapService } from './rbac-bootstrap.service';
import { RbacPolicyHealthIndicator } from './rbac-policy.health';
import { RbacGuard } from './rbac.guard';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Role,
      Permission,
      PermissionAction,
      Grant,
      GrantAction,
      UserRole,
      PolicyState,
    ]),
    SessionModule,
    TerminusModule,
  ],
  controllers: [RbacAdminController],
  providers: [
    PolicySnapshotService,
    RbacAdminService,
    RbacBootstrapService,
    DefaultRoleService,
    RbacGuard,
    RbacAuditInterceptor,
    RbacPolicyHealthIndicator,
  ],
  /** `RbacGuard` and the snapshot are exported so other modules can protect routes. */
  exports: [
    PolicySnapshotService,
    RbacBootstrapService,
    RbacGuard,
    DefaultRoleService,
    RbacPolicyHealthIndicator,
  ],
})
export class RbacModule {}
