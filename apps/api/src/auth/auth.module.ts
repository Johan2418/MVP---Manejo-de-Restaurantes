import { Global, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';
import { SessionGuard } from './session.guard';
import { TenantRoleGuard } from './tenant-role.guard';

@Global()
@Module({
  imports: [AuditModule],
  controllers: [AuthController],
  providers: [AuthService, SessionService, SessionGuard, TenantRoleGuard],
  exports: [AuthService, SessionService, SessionGuard, TenantRoleGuard],
})
export class AuthModule {}
