import { Prisma } from '@prisma/client';

export type MonthlyCashFlow = {
  month: string;
  currency: string;
  income: number;
  expense: number;
};
export type MonthlyCategoryCashFlow = {
  month: string;
  currency: string;
  direction: 'INCOME' | 'EXPENSE';
  category_id: number | null;
  category: string;
  icon: string | null;
  amount: number;
};

// Both aggregates use the same owner, time window, sign and NORMAL classification.
const normalTransactions = (userId: number, since: Date) => Prisma.sql`
  FROM transactions t
  INNER JOIN wallets w ON w.id = t.wallet_id AND w.user_id = ${userId}
  LEFT JOIN categories c ON c.id = t.category_id
  WHERE t.transaction_date >= ${since} AND t.transaction_date <= NOW()
    AND COALESCE(c.cash_flow_group, 'NORMAL') = 'NORMAL'
`;
export const monthlyCashFlowQuery = (
  userId: number,
  currency: string,
  since: Date,
) => Prisma.sql`
  SELECT DATE_FORMAT(t.transaction_date, '%Y-%m') AS month,
    COALESCE(t.currency, w.currency, ${currency}) AS currency,
    SUM(CASE WHEN t.amount >= 0 THEN t.amount ELSE 0 END) AS income,
    SUM(CASE WHEN t.amount < 0 THEN -t.amount ELSE 0 END) AS expense
  ${normalTransactions(userId, since)}
  GROUP BY month, currency ORDER BY month ASC, currency ASC
`;
export const monthlyCategoryCashFlowQuery = (
  userId: number,
  currency: string,
  since: Date,
) => Prisma.sql`
  SELECT DATE_FORMAT(t.transaction_date, '%Y-%m') AS month,
    COALESCE(t.currency, w.currency, ${currency}) AS currency,
    CASE WHEN t.amount < 0 THEN 'EXPENSE' ELSE 'INCOME' END AS direction,
    c.id AS category_id, COALESCE(c.name, 'Chưa phân loại') AS category, c.icon AS icon,
    SUM(ABS(t.amount)) AS amount
  ${normalTransactions(userId, since)}
  GROUP BY month, currency, direction, c.id, c.name, c.icon
  ORDER BY month ASC, currency ASC, amount DESC, category_id ASC
`;

export function buildMonthlyCashFlowReply(
  totals: MonthlyCashFlow[],
  categories: MonthlyCategoryCashFlow[],
  question: string,
  now = new Date(),
): { message: string; categorySpending: MonthlyCategoryCashFlow[] } | null {
  const text = question
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd');
  // Do not capture transaction commands, forecasts or requests for individual entries.
  if (
    /\b(them|ghi|tao|sua|xoa|du bao|ke hoach|tung giao dich|chi tiet)\b/.test(
      text,
    ) ||
    /^\s*nhap\b/.test(text) ||
    !/\b(bao nhieu|tong|danh muc|chi vao dau|chi cho gi|chi tieu gi|khoan nao)\b/.test(
      text,
    )
  )
    return null;
  const vietnamDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  let year = Number(vietnamDate.find((p) => p.type === 'year')!.value);
  let month = Number(vietnamDate.find((p) => p.type === 'month')!.value);
  if (/\bthang truoc\b/.test(text)) {
    if (--month === 0) {
      month = 12;
      year--;
    }
  } else if (!/\bthang nay\b/.test(text)) {
    const explicit = /\bthang (\d{1,2})(?:\s+nam (\d{4}))?\b/.exec(text);
    if (!explicit || Number(explicit[1]) < 1 || Number(explicit[1]) > 12)
      return null;
    month = Number(explicit[1]);
    year = Number(explicit[2] ?? year);
  }
  const expense = /\bchi\b/.test(text),
    income = /\bthu\b/.test(text);
  if (!expense && !income) return null;
  const key = `${year}-${String(month).padStart(2, '0')}`;
  const monthTotals = totals.filter((row) => row.month === key);
  if (!monthTotals.length)
    return {
      message: `Chưa có dữ liệu thu chi trong tháng ${month} năm ${year}.`,
      categorySpending: [],
    };
  const lines: string[] = [],
    categorySpending: MonthlyCategoryCashFlow[] = [];
  for (const total of monthTotals) {
    const money = (value: number) =>
      new Intl.NumberFormat('vi-VN', {
        maximumFractionDigits: total.currency === 'VND' ? 0 : 2,
      }).format(value) + ` ${total.currency}`;
    for (const direction of [
      ...(expense ? ['EXPENSE' as const] : []),
      ...(income ? ['INCOME' as const] : []),
    ]) {
      const label = direction === 'EXPENSE' ? 'chi' : 'thu';
      const amount = direction === 'EXPENSE' ? total.expense : total.income;
      const groups = categories.filter(
        (row) =>
          row.month === key &&
          row.currency === total.currency &&
          row.direction === direction,
      );
      lines.push(
        `Trong tháng ${month} năm ${year}, bạn đã ${label} tổng cộng ${money(amount)}.`,
      );
      const sum = groups.reduce(
        (n, row) => n.plus(row.amount),
        new Prisma.Decimal(0),
      );
      // A concurrent write between the two SELECTs must not produce a false breakdown.
      if (!sum.equals(new Prisma.Decimal(amount))) {
        lines.push(
          'Chi tiết danh mục đang được cập nhật. Bạn vui lòng thử lại.',
        );
        continue;
      }
      if (!groups.some((row) => row.category_id === null))
        groups.push({
          month: key,
          currency: total.currency,
          direction,
          category_id: null,
          category: 'Chưa phân loại',
          icon: null,
          amount: 0,
        });
      lines.push(`Các khoản ${label} theo danh mục:`);
      for (const group of groups)
        lines.push(`- ${group.category}: ${money(group.amount)}`);
      if (direction === 'EXPENSE') categorySpending.push(...groups);
    }
  }
  return { message: lines.join('\n'), categorySpending };
}
