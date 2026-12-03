import { Prisma, PrismaClient } from '@prisma/client';
import {
  monthlyCashFlowQuery,
  monthlyCategoryCashFlowQuery,
  buildMonthlyCashFlowReply,
  type MonthlyCashFlow,
  type MonthlyCategoryCashFlow,
} from '../src/chatbot/monthly-cash-flow';

// Opt-in only: never fall back to DATABASE_URL or any application configuration.
const qaUrl = process.env.QA_DATABASE_URL;
if (!qaUrl)
  throw new Error(
    'QA_DATABASE_URL must explicitly select the isolated QA database',
  );
const parsed = new URL(qaUrl);
if (
  parsed.hostname !== '127.0.0.1' ||
  parsed.port !== '3307' ||
  !/^\/nova_qa_[a-zA-Z0-9_]+$/.test(parsed.pathname)
)
  throw new Error('Only loopback MySQL:3307 / nova_qa_* is allowed');
const db = new PrismaClient({ datasources: { db: { url: qaUrl } } });
afterAll(async () => db.$disconnect());

it('executes actual SQL: uncategorized and signed amounts, owner/month/currency isolation, excludes loans and transfers', async () => {
  const rollback = new Error('rollback synthetic QA fixture');
  try {
    await db.$transaction(
      async (tx) => {
        const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const user = await tx.users.create({
          data: {
            email: `cashflow-${stamp}@example.test`,
            password: 'unusable-fixture-hash',
            full_name: 'Nguyễn Minh Anh',
          },
        });
        const other = await tx.users.create({
          data: {
            email: `cashflow-other-${stamp}@example.test`,
            password: 'unusable-fixture-hash',
            full_name: 'Trần Minh Hà',
          },
        });
        const wallet = await tx.wallets.create({
          data: { user_id: user.id, name: 'Tiền mặt', currency: 'VND' },
        });
        const otherWallet = await tx.wallets.create({
          data: { user_id: other.id, name: 'Tiền mặt', currency: 'VND' },
        });
        const food = await tx.categories.create({
          data: {
            user_id: user.id,
            name: 'Ăn uống',
            type: 'EXPENSE',
            cash_flow_group: 'NORMAL',
          },
        });
        const loan = await tx.categories.create({
          data: {
            user_id: user.id,
            name: 'Cho vay',
            type: 'EXPENSE',
            cash_flow_group: 'LOAN_DEBT',
          },
        });
        const saving = await tx.categories.create({
          data: {
            user_id: user.id,
            name: 'Chuyển ví',
            type: 'EXPENSE',
            cash_flow_group: 'SAVING_TRANSFER',
          },
        });
        const now = new Date();
        now.setUTCDate(2);
        now.setUTCHours(0, 0, 0, 0);
        // Use a completed month so this remains valid even when invoked on the first day.
        now.setUTCMonth(now.getUTCMonth() - 1);
        const since = new Date(now);
        since.setUTCDate(1);
        since.setUTCMonth(since.getUTCMonth() - 1);
        const older = new Date(now);
        older.setUTCMonth(older.getUTCMonth() - 1);
        for (const [category_id, amount, currency, ownerWallet, date] of [
          [food.id, -40000, 'VND', wallet.id, now],
          [null, -60000, 'VND', wallet.id, now],
          [food.id, 200000, 'VND', wallet.id, now],
          [loan.id, -500000, 'VND', wallet.id, now],
          [saving.id, -800000, 'VND', wallet.id, now],
          [null, -999000, 'VND', otherWallet.id, now],
          [null, -2.5, 'USD', wallet.id, now],
          [null, -7000, 'VND', wallet.id, older],
        ] as const)
          await tx.transactions.create({
            data: {
              wallet_id: ownerWallet,
              category_id,
              amount,
              currency,
              transaction_date: date,
              note: 'Chi tiêu sinh hoạt',
            },
          });
        const totals = await tx.$queryRaw<MonthlyCashFlow[]>(
          monthlyCashFlowQuery(user.id, 'VND', since),
        );
        const categories = await tx.$queryRaw<MonthlyCategoryCashFlow[]>(
          monthlyCategoryCashFlowQuery(user.id, 'VND', since),
        );
        const key = now.toISOString().slice(0, 7);
        const current = totals.find(
          (row) => row.month === key && row.currency === 'VND',
        )!;
        expect(Number(current.income)).toBe(200000);
        expect(Number(current.expense)).toBe(100000);
        expect(
          Number(
            totals.find((row) => row.month === key && row.currency === 'USD')!
              .expense,
          ),
        ).toBe(2.5);
        const subset = categories.filter(
          (row) =>
            row.month === key &&
            row.currency === 'VND' &&
            row.direction === 'EXPENSE',
        );
        expect(subset.map((row) => [row.category, Number(row.amount)])).toEqual(
          [
            ['Chưa phân loại', 60000],
            ['Ăn uống', 40000],
          ],
        );
        const result = buildMonthlyCashFlowReply(
          totals.map((row) => ({
            ...row,
            income: Number(row.income),
            expense: Number(row.expense),
          })),
          categories.map((row) => ({ ...row, amount: Number(row.amount) })),
          `Tháng ${now.getUTCMonth() + 1} năm ${now.getUTCFullYear()} tôi chi bao nhiêu?`,
          new Date(),
        )!;
        expect(result.message).toContain('100.000 VND');
        expect(result.message).toContain('Chưa phân loại: 60.000 VND');
        expect(result.message).not.toContain('Cho vay');
        expect(result.message).not.toContain('Chuyển ví');
        expect(
          result.categorySpending
            .filter((row) => row.currency === 'VND')
            .reduce((n, row) => n.plus(row.amount), new Prisma.Decimal(0))
            .toNumber(),
        ).toBe(100000);
        throw rollback;
      },
      { timeout: 30000 },
    );
  } catch (error) {
    if (error !== rollback) throw error;
  }
}, 40000);
