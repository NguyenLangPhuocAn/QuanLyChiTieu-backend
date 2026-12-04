import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuthRateLimiter,
  LoginRateLimitGuard,
  ForgotPasswordRateLimitGuard,
} from './auth-rate.guard';

@Module({
  controllers: [UsersController],
  providers: [
    UsersService,
    PrismaService,
    AuthRateLimiter,
    LoginRateLimitGuard,
    ForgotPasswordRateLimitGuard,
  ],
  exports: [UsersService],
})
export class UsersModule {}
