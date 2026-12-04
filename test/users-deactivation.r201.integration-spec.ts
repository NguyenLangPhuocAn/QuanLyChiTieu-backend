import * as bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import { PrismaClient, DeactivationReason, users_role } from '@prisma/client';
import { UsersService } from '../src/users/users.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { CurrencyService } from '../src/currency/currency.service';

// Never run this migration-dependent suite against the shared QA schema.
const url = process.env.R201_TEMP_DATABASE_URL;
if (!url) throw new Error('Explicit R201_TEMP_DATABASE_URL is required');
const endpoint = new URL(url);
if (
  endpoint.hostname !== '127.0.0.1' ||
  endpoint.port !== '3307' ||
  !/^\/nova_qa_r201_tmp_[a-f0-9]{8}$/.test(endpoint.pathname) ||
  process.env.DATABASE_URL !== url
)
  throw new Error('Only a newly owned temporary MySQL schema is allowed');

const db = new PrismaClient({ datasources: { db: { url } } });
const service = new UsersService(
  db as PrismaService,
  new CurrencyService(db as PrismaService),
);
const locked = 'Tài khoản đã bị khóa, vui lòng liên hệ quản trị viên';
let serial = 0;
const runId = randomUUID().slice(0, 8);
let hash: string;
let actor: { userId: number; role: string; email: string };
const password = 'fixture-only-password';

beforeAll(async () => {
  hash = await bcrypt.hash(password, 4);
  const admin =
    (await db.users.findUnique({ where: { email: 'admin@gmail.com' } })) ??
    (await db.users.create({
      data: {
        email: 'admin@gmail.com',
        password: hash,
        full_name: 'Quản trị viên',
        role: 'ADMIN',
      },
    }));
  actor = { userId: admin.id, role: 'ADMIN', email: admin.email };
});
afterAll(async () => db.$disconnect());

async function user(
  reason: DeactivationReason | null = null,
  role: users_role = 'BASIC',
  active = true,
) {
  return db.users.create({
    data: {
      email: `linh-${runId}-${++serial}@example.test`,
      password: hash,
      full_name: 'Nguyễn Ngọc Linh',
      is_active: active,
      deactivation_reason: reason,
      deleted_at: active ? null : new Date(),
      role,
    },
  });
}
function profile(email: string) {
  return { email, providerId: 'fixture-provider-subject' };
}

it('R2-01 migration adds only a nullable SELF/ADMIN column with NULL default', async () => {
  const columns = await db.$queryRaw<
    Array<{
      COLUMN_TYPE: string;
      IS_NULLABLE: string;
      COLUMN_DEFAULT: string | null;
    }>
  >`
    SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='deactivation_reason'
  `;
  expect(columns).toEqual([
    {
      COLUMN_TYPE: "enum('SELF','ADMIN')",
      IS_NULLABLE: 'YES',
      COLUMN_DEFAULT: null,
    },
  ]);
  const row = await db.users.create({
    data: {
      email: `lan-${runId}@example.test`,
      password: hash,
      full_name: 'Trần Ngọc Lan',
      is_active: false,
    },
  });
  expect(row.deactivation_reason).toBeNull();
});

it.each(['email', 'mobile Google'] as const)(
  'R2-01 self-close then %s restores without changing financial data',
  async (method) => {
    const row = await user();
    const wallet = await db.wallets.create({
      data: {
        user_id: row.id,
        name: 'Tiền mặt',
        currency: 'VND',
        balance: 820000,
      },
    });
    const entry = await db.transactions.create({
      data: {
        wallet_id: wallet.id,
        amount: -180000,
        currency: 'VND',
        note: 'Mua chảo chống dính',
        transaction_date: new Date(),
      },
    });
    await service.login(row.email, password);
    await service.deactivateSelf(row.id);
    const closed = await db.users.findUniqueOrThrow({ where: { id: row.id } });
    expect(closed.is_active).toBe(false);
    expect(closed.deactivation_reason).toBe('SELF');
    expect(closed.deleted_at).not.toBeNull();
    const tokens = await db.$queryRaw<
      Array<{ active: bigint }>
    >`SELECT COUNT(*) AS active FROM refresh_tokens WHERE user_id=${row.id} AND revoked_at IS NULL`;
    expect(Number(tokens[0].active)).toBe(0);
    if (method === 'email') {
      const result = await service.login(row.email, password);
      expect(result.restored).toBe(true);
    } else await service.loginMobileWithGoogle(profile(row.email));
    const restored = await db.users.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(restored.is_active).toBe(true);
    expect(restored.deactivation_reason).toBeNull();
    expect(restored.deleted_at).toBeNull();
    expect(await db.wallets.findUnique({ where: { id: wallet.id } })).toEqual(
      wallet,
    );
    expect(
      await db.transactions.findUnique({ where: { id: entry.id } }),
    ).toEqual(entry);
  },
);

it.each(['ADMIN', null] as const)(
  'R2-01 inactive reason %s rejects email/mobile Google and writes no refresh token',
  async (reason) => {
    const row = await user(reason, 'BASIC', false);
    await expect(service.login(row.email, password)).rejects.toThrow(locked);
    await expect(
      service.loginMobileWithGoogle(profile(row.email)),
    ).rejects.toThrow(locked);
    expect(await db.users.findUnique({ where: { id: row.id } })).toEqual(row);
    const tokens = await db.$queryRaw<
      Array<{ count: bigint }>
    >`SELECT COUNT(*) AS count FROM refresh_tokens WHERE user_id=${row.id}`;
    expect(Number(tokens[0].count)).toBe(0);
  },
);

it.each(['SELF', 'ADMIN', null] as const)(
  'R2-01 inactive ADMIN role reason %s rejects email and both Google paths',
  async (reason) => {
    const row = await user(reason, 'ADMIN', false);
    await expect(service.login(row.email, password)).rejects.toThrow(locked);
    await expect(
      service.loginMobileWithGoogle(profile(row.email)),
    ).rejects.toThrow(locked);
    await expect(service.loginWithGoogle(profile(row.email))).rejects.toThrow(
      locked,
    );
    expect(await db.users.findUnique({ where: { id: row.id } })).toEqual(row);
  },
);

it.each(['remove', 'update'] as const)(
  'R2-01 admin %s blocks login; admin reopen permits login and clears reason',
  async (method) => {
    const row = await user();
    await service.login(row.email, password);
    if (method === 'remove') await service.remove(row.id, actor);
    else
      await service.update(
        row.id,
        { is_active: false, deactivation_reason: 'SELF' },
        actor,
      );
    let current = await db.users.findUniqueOrThrow({ where: { id: row.id } });
    expect(current.is_active).toBe(false);
    expect(current.deactivation_reason).toBe('ADMIN');
    expect(current.deleted_at).not.toBeNull();
    // A late self-close must not relabel an administrator suspension as SELF.
    await service.deactivateSelf(row.id);
    expect(
      (await db.users.findUniqueOrThrow({ where: { id: row.id } }))
        .deactivation_reason,
    ).toBe('ADMIN');
    await expect(service.login(row.email, password)).rejects.toThrow(locked);
    await expect(
      service.loginMobileWithGoogle(profile(row.email)),
    ).rejects.toThrow(locked);
    await service.update(row.id, { is_active: true }, actor);
    current = await db.users.findUniqueOrThrow({ where: { id: row.id } });
    expect(current.is_active).toBe(true);
    expect(current.deactivation_reason).toBeNull();
    expect(current.deleted_at).toBeNull();
    const result = await service.login(row.email, password);
    expect(result.restored).toBe(false);
  },
);

it('R2-01 legacy NULL reason requires admin reopen before login', async () => {
  const row = await user(null, 'BASIC', false);
  await expect(service.login(row.email, password)).rejects.toThrow(locked);
  await service.update(row.id, { is_active: true }, actor);
  const result = await service.login(row.email, password);
  expect(result.restored).toBe(false);
});

it('R2-01 conditional restore cannot overwrite a current ADMIN suspension', async () => {
  const row = await user('ADMIN', 'BASIC', false);
  const restore = service as unknown as {
    restoreAccount(id: number): Promise<unknown>;
  };
  await expect(restore.restoreAccount(row.id)).rejects.toThrow(locked);
  expect(await db.users.findUnique({ where: { id: row.id } })).toEqual(row);
});

it('R2-01 an admin reopened by the super-admin can use web Google normally', async () => {
  const row = await user('ADMIN', 'ADMIN', false);
  await service.update(row.id, { is_active: true }, actor);
  const result = await service.loginWithGoogle(profile(row.email));
  expect(result.message).toBe('Đăng nhập Google thành công');
  const current = await db.users.findUniqueOrThrow({ where: { id: row.id } });
  expect(current.is_active).toBe(true);
  expect(current.deactivation_reason).toBeNull();
});
