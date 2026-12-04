import { UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { UsersService } from './users.service';
import { PrismaService } from '../prisma/prisma.service';
import { CurrencyService } from '../currency/currency.service';

jest.mock('bcrypt', () => ({ compare: jest.fn() }));

describe('R2-01 account closure versus administrative suspension', () => {
  const locked = 'Tài khoản đã bị khóa, vui lòng liên hệ quản trị viên';
  const user = {
    id: 701,
    email: 'linh@example.test',
    full_name: 'Nguyễn Ngọc Linh',
    password: 'fixture-hash-only',
    role: 'BASIC',
    is_active: true,
    deleted_at: null as Date | null,
    deactivation_reason: null as 'SELF' | 'ADMIN' | null,
  };
  const actor = { userId: 702, role: 'ADMIN', email: 'admin@gmail.com' };
  const profile = { email: user.email, providerId: 'fixture-provider-subject' };
  const prisma = {
    users: {
      findUnique: jest.fn(),
      update: jest.fn<
        Promise<typeof user>,
        [{ data: Record<string, unknown> }]
      >(),
    },
    wallets: { count: jest.fn() },
    admin_logs: { create: jest.fn() },
    $executeRaw: jest.fn<
      Promise<number>,
      [TemplateStringsArray, ...unknown[]]
    >(),
  };
  let service: UsersService;
  let issueTokens: jest.Mock;
  const compare = bcrypt.compare as unknown as jest.Mock<
    Promise<boolean>,
    [string, string]
  >;

  beforeEach(() => {
    jest.resetAllMocks();
    compare.mockResolvedValue(true);
    prisma.$executeRaw.mockResolvedValue(1);
    prisma.users.update.mockResolvedValue(user);
    prisma.wallets.count.mockResolvedValue(0);
    service = new UsersService(
      prisma as unknown as PrismaService,
      {} as CurrencyService,
    );
    issueTokens = jest.fn(() => Promise.resolve({}));
    // Real status logic, without generating credentials or sending Google requests.
    Object.defineProperty(service, 'issueTokenPair', { value: issueTokens });
  });

  it.each(['ADMIN', null] as const)(
    'rejects email and mobile Google when the inactive reason is %s',
    async (reason) => {
      prisma.users.findUnique.mockResolvedValue({
        ...user,
        is_active: false,
        deleted_at: new Date(),
        deactivation_reason: reason,
      });
      await expect(
        service.login(user.email, 'fixture-input-only'),
      ).rejects.toThrow(locked);
      await expect(service.loginMobileWithGoogle(profile)).rejects.toThrow(
        locked,
      );
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.users.update).not.toHaveBeenCalled();
      expect(issueTokens).not.toHaveBeenCalled();
    },
  );

  it.each(['email', 'mobile Google'] as const)(
    'restores a SELF closure through %s and clears the reason',
    async (method) => {
      prisma.users.findUnique
        .mockResolvedValueOnce({
          ...user,
          is_active: false,
          deactivation_reason: 'SELF',
          deleted_at: new Date(),
        })
        .mockResolvedValueOnce(user);
      const result =
        method === 'email'
          ? service.login(user.email, 'fixture-input-only')
          : service.loginMobileWithGoogle(profile);
      await expect(result).resolves.toBeDefined();
      expect(
        prisma.$executeRaw.mock.calls.some(([sql]) =>
          String(sql).includes('deactivation_reason = NULL'),
        ),
      ).toBe(true);
      expect(issueTokens).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['SELF', 'ADMIN', null] as const)(
    'never self-restores an inactive ADMIN role (reason=%s) through any login',
    async (reason) => {
      prisma.users.findUnique.mockResolvedValue({
        ...user,
        role: 'ADMIN',
        is_active: false,
        deactivation_reason: reason,
      });
      await expect(
        service.login(user.email, 'fixture-input-only'),
      ).rejects.toThrow(locked);
      await expect(service.loginMobileWithGoogle(profile)).rejects.toThrow(
        locked,
      );
      await expect(service.loginWithGoogle(profile)).rejects.toThrow(locked);
      expect(issueTokens).not.toHaveBeenCalled();
    },
  );

  it('writes distinguishable ADMIN and SELF reasons and revokes sessions', async () => {
    prisma.users.findUnique.mockResolvedValue(user);
    await service.remove(user.id, actor);
    expect(
      prisma.$executeRaw.mock.calls.some(([sql]) =>
        String(sql).includes("deactivation_reason = 'ADMIN'"),
      ),
    ).toBe(true);
    prisma.$executeRaw.mockClear();
    await service.deactivateSelf(user.id);
    expect(
      prisma.$executeRaw.mock.calls.some(([sql]) =>
        String(sql).includes("deactivation_reason = 'SELF'"),
      ),
    ).toBe(true);
    expect(
      prisma.$executeRaw.mock.calls.some(([sql]) =>
        String(sql).includes('UPDATE refresh_tokens'),
      ),
    ).toBe(true);
  });

  it('admin disable marks ADMIN and admin enable clears reason/deleted_at', async () => {
    prisma.users.findUnique.mockResolvedValue(user);
    await service.update(user.id, { is_active: false }, actor);
    const disabled = prisma.users.update.mock.calls.at(-1)?.[0] as {
      data: Record<string, unknown>;
    };
    expect(disabled.data.is_active).toBe(false);
    expect(disabled.data.deactivation_reason).toBe('ADMIN');
    expect(disabled.data.deleted_at).toBeInstanceOf(Date);
    expect(prisma.$executeRaw).toHaveBeenCalled();
    await service.update(user.id, { is_active: true }, actor);
    const enabled = prisma.users.update.mock.calls.at(-1)?.[0] as {
      data: Record<string, unknown>;
    };
    expect(enabled.data.is_active).toBe(true);
    expect(enabled.data.deactivation_reason).toBeNull();
    expect(enabled.data.deleted_at).toBeNull();
    await expect(
      service.login(user.email, 'fixture-input-only'),
    ).resolves.toMatchObject({ restored: false });
  });

  it('checks the password before restoring SELF', async () => {
    prisma.users.findUnique.mockResolvedValue({
      ...user,
      is_active: false,
      deactivation_reason: 'SELF',
    });
    compare.mockResolvedValue(false);
    await expect(
      service.login(user.email, 'fixture-input-only'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('cannot restore a SELF snapshot if an admin locked it before the write', async () => {
    prisma.users.findUnique
      .mockResolvedValueOnce({
        ...user,
        is_active: false,
        deactivation_reason: 'SELF',
      })
      .mockResolvedValueOnce({
        ...user,
        is_active: false,
        deactivation_reason: 'ADMIN',
      });
    prisma.$executeRaw.mockResolvedValueOnce(0);
    await expect(
      service.login(user.email, 'fixture-input-only'),
    ).rejects.toThrow(locked);
    expect(issueTokens).not.toHaveBeenCalled();
  });
});
