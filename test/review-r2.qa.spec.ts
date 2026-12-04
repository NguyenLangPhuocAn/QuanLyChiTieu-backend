import * as bcrypt from 'bcrypt';
import { UsersService } from '../src/users/users.service';
import { mkdtemp, writeFile, rm, access } from 'fs/promises';
import { join, dirname } from 'path';
import { tmpdir } from 'os';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { TransactionsService } from '../src/transactions/transactions.service';
import { CurrencyService } from '../src/currency/currency.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { FinancialPlansService } from '../src/financial-plans/financial-plans.service';
import { SavingsService } from '../src/savings/savings.service';
import { PersonalBackupService } from '../src/personal-backup/personal-backup.service';

const qaUrl = process.env.QA_DATABASE_URL;
if (!qaUrl) throw new Error('Explicit QA_DATABASE_URL required');
const endpoint = new URL(qaUrl);
if (
  endpoint.hostname !== '127.0.0.1' ||
  endpoint.port !== '3307' ||
  endpoint.pathname !== '/nova_qa_bills_20261026_1792991677270'
)
  throw new Error('Only the designated loopback QA schema is allowed');
const db = new PrismaClient({ datasources: { db: { url: qaUrl } } });
afterAll(async () => db.$disconnect());

async function fixture(
  work: (
    tx: Prisma.TransactionClient,
    userId: number,
    walletId: number,
    categoryId: number,
  ) => Promise<void>,
) {
  const rollback = new Error('rollback owned QA fixture');
  try {
    await db.$transaction(
      async (tx) => {
        const user = await tx.users.create({
          data: {
            email: `linh-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`,
            password: 'unusable-fixture-hash',
            full_name: 'Nguyễn Ngọc Linh',
            role: 'PREMIUM',
          },
        });
        const wallet = await tx.wallets.create({
          data: {
            user_id: user.id,
            name: 'Tiền mặt',
            currency: 'VND',
            balance: 1000000,
          },
        });
        const category = await tx.categories.create({
          data: {
            user_id: user.id,
            name: 'Ăn uống',
            type: 'EXPENSE',
            cash_flow_group: 'NORMAL',
          },
        });
        await work(tx, user.id, wallet.id, category.id);
        throw rollback;
      },
      { timeout: 30000 },
    );
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

it('R2-02 clears a category explicitly without changing money, but an omitted category stays unchanged', async () => {
  await fixture(async (tx, userId, walletId, categoryId) => {
    const row = await tx.transactions.create({
      data: {
        wallet_id: walletId,
        category_id: categoryId,
        amount: -18000,
        currency: 'VND',
        note: 'Xôi đậu buổi sáng',
        transaction_date: new Date('2026-11-02T00:00:00Z'),
      },
    });
    const facade = new Proxy(tx, {
      get: (target, key) =>
        key === '$transaction'
          ? (callback: (client: Prisma.TransactionClient) => unknown) =>
              callback(tx)
          : (Reflect.get(target, key) as unknown),
    }) as unknown as PrismaService;
    const service = new TransactionsService(
      facade,
      new CurrencyService(facade),
      {
        createBudgetAlertsForWallet: () => Promise.resolve([]),
      } as unknown as NotificationsService,
    );
    await service.update(userId, row.id, { note: 'Xôi đậu nóng' });
    expect(
      (await tx.transactions.findUniqueOrThrow({ where: { id: row.id } }))
        .category_id,
    ).toBe(categoryId);
    await service.update(userId, row.id, { category_id: null });
    expect(
      await tx.transactions.findUniqueOrThrow({ where: { id: row.id } }),
    ).toMatchObject({
      category_id: null,
      amount: new Prisma.Decimal(-18000),
      wallet_id: walletId,
    });
    expect(
      (await tx.wallets.findUniqueOrThrow({ where: { id: walletId } })).balance,
    ).toEqual(new Prisma.Decimal(1000000));
  });
});

it('R2-04 forecast includes uncategorized signed cash flow and excludes loans/transfers', async () => {
  await fixture(async (tx, userId, walletId, categoryId) => {
    const loan = await tx.categories.create({
      data: {
        user_id: userId,
        name: 'Cho vay',
        type: 'EXPENSE',
        cash_flow_group: 'LOAN_DEBT',
      },
    });
    const transfer = await tx.categories.create({
      data: {
        user_id: userId,
        name: 'Chuyển ví',
        type: 'EXPENSE',
        cash_flow_group: 'SAVING_TRANSFER',
      },
    });
    for (const [category_id, amount] of [
      [categoryId, -20000],
      [null, -10000],
      [categoryId, 40000],
      [loan.id, -500000],
      [transfer.id, -700000],
    ] as const)
      await tx.transactions.create({
        data: {
          wallet_id: walletId,
          category_id,
          amount,
          currency: 'VND',
          note: 'Khoản sinh hoạt',
          transaction_date: new Date('2026-11-02T00:00:00Z'),
        },
      });
    const result = await new FinancialPlansService(
      tx as unknown as PrismaService,
      { findAll: () => Promise.resolve([]) } as unknown as SavingsService,
    ).getOverview(userId, new Date('2026-12-04T00:00:00Z'));
    expect(
      result.cashflow_plans[0].history.find((row) => row.month === '2026-11'),
    ).toMatchObject({ income: 40000, expense: 30000, transaction_count: 3 });
    expect(result.cashflow_plans[0].spending_actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'Chưa phân loại' }),
      ]),
    );
  });
});

it('R2-15 exports and previews an uncategorized normal transaction without marking it special', async () => {
  await fixture(async (tx, userId, walletId) => {
    await tx.transactions.create({
      data: {
        wallet_id: walletId,
        category_id: null,
        amount: -10000,
        currency: 'VND',
        note: 'Mua nước suối',
        transaction_date: new Date('2026-11-02T00:00:00Z'),
      },
    });
    const service = new PersonalBackupService(
      tx as unknown as PrismaService,
      {} as TransactionsService,
    );
    const exported = await service.export(userId);
    const preview = await service.preview(
      userId,
      Buffer.from(exported.base64, 'base64'),
    );
    expect(preview.summary).toMatchObject({
      total: 1,
      invalid: 0,
      duplicate: 1,
    });
    expect(preview.rows[0]).toMatchObject({
      status: 'DUPLICATE',
      category: null,
    });
  });
});

it('R2-07 atomically allows only one more OTP guess when four of five attempts are already used', async () => {
  await fixture(async (tx, userId) => {
    const user = await tx.users.findUniqueOrThrow({ where: { id: userId } });
    const reset = await tx.password_resets.create({
      data: {
        email: user.email,
        token: await bcrypt.hash('135790', 4),
        selector: 'selector-' + userId,
        expired_at: new Date(Date.now() + 300000),
        attempt_count: 4,
      },
    });
    const service = new UsersService(
      tx as unknown as PrismaService,
      {} as CurrencyService,
    );
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        service.verifyResetOtp(user.email, '246801'),
      ),
    );
    expect(results.every((row) => row.status === 'rejected')).toBe(true);
    expect(
      (await tx.password_resets.findUniqueOrThrow({ where: { id: reset.id } }))
        .attempt_count,
    ).toBe(5);
  });
});

async function removeOwnedReceiptFixture(dir: string) {
  if (
    dirname(dir) !== tmpdir() ||
    !dir.startsWith(join(tmpdir(), 'nova-r203-'))
  )
    throw Error('Refusing unexpected cleanup path');
  await rm(dir, { recursive: true, force: true });
}

it('R2-03 commits deletion before cleaning and retains an image until the final reference is gone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nova-r203-'));
  let userId = 0,
    walletId = 0;
  try {
    const user = await db.users.create({
      data: {
        email: 'linh-' + Date.now() + '@example.test',
        password: 'unusable-fixture-hash',
        full_name: 'Nguyễn Ngọc Linh',
      },
    });
    userId = user.id;
    const wallet = await db.wallets.create({
      data: {
        user_id: userId,
        name: 'Tiền mặt',
        currency: 'VND',
        balance: 1000000,
      },
    });
    walletId = wallet.id;
    const image = join(dir, 'hoa-don.jpg');
    await writeFile(image, 'owned synthetic image');
    const a = await db.transactions.create({
      data: {
        wallet_id: walletId,
        amount: -25000,
        currency: 'VND',
        note: 'Cà phê sáng',
        receipt_image: 'hoa-don.jpg',
        transaction_date: new Date('2026-11-02T00:00:00Z'),
      },
    });
    const b = await db.transactions.create({
      data: {
        wallet_id: walletId,
        amount: -15000,
        currency: 'VND',
        note: 'Sữa đậu nành',
        receipt_image: 'hoa-don.jpg',
        transaction_date: new Date('2026-11-02T00:00:00Z'),
      },
    });
    const service = new TransactionsService(
      db as unknown as PrismaService,
      new CurrencyService(db as unknown as PrismaService),
      {} as NotificationsService,
    );
    Object.defineProperty(service, 'receiptUploadDir', { value: dir });
    await service.remove(userId, a.id);
    expect(
      await db.transactions.findUnique({ where: { id: a.id } }),
    ).toBeNull();
    await expect(access(image)).resolves.toBeUndefined();
    expect(
      (await db.transactions.findUniqueOrThrow({ where: { id: b.id } }))
        .receipt_image,
    ).toBe('hoa-don.jpg');
    await service.remove(userId, b.id);
    await expect(access(image)).rejects.toThrow();
  } finally {
    if (walletId) {
      await db.transactions.deleteMany({ where: { wallet_id: walletId } });
      await db.wallets.deleteMany({ where: { id: walletId, user_id: userId } });
    }
    if (userId)
      await db.users.deleteMany({
        where: { id: userId, email: { endsWith: '@example.test' } },
      });
    await removeOwnedReceiptFixture(dir);
  }
});
