import { buildMonthlyCashFlowReply as reply } from './monthly-cash-flow';
const now = new Date('2026-12-02T10:00:00Z');
const totals = [
  { month: '2026-12', currency: 'VND', income: 15000000, expense: 569000 },
];
const groups = [
  {
    month: '2026-12',
    currency: 'VND',
    direction: 'EXPENSE' as const,
    category_id: 1,
    category: 'Ăn uống',
    icon: null,
    amount: 454000,
  },
  {
    month: '2026-12',
    currency: 'VND',
    direction: 'EXPENSE' as const,
    category_id: 2,
    category: 'Di chuyển',
    icon: null,
    amount: 105000,
  },
  {
    month: '2026-12',
    currency: 'VND',
    direction: 'EXPENSE' as const,
    category_id: null,
    category: 'Chưa phân loại',
    icon: null,
    amount: 10000,
  },
];
it('answers the exact observed monthly question with a reconciled uncategorized breakdown', () => {
  const result = reply(totals, groups, 'Tháng này tôi chi bao nhiêu?', now)!;
  expect(result.message).toBe(
    'Trong tháng 12 năm 2026, bạn đã chi tổng cộng 569.000 VND.\nCác khoản chi theo danh mục:\n- Ăn uống: 454.000 VND\n- Di chuyển: 105.000 VND\n- Chưa phân loại: 10.000 VND',
  );
  expect(result.categorySpending.reduce((n, row) => n + row.amount, 0)).toBe(
    569000,
  );
});
it('separates months and currencies without truncating category rows', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    ...groups[0],
    category_id: i + 1,
    category: `Khoản ${i + 1}`,
    amount: 1,
  }));
  const result = reply(
    [
      { ...totals[0], expense: 12 },
      { ...totals[0], currency: 'USD', expense: 0.3 },
    ],
    [
      ...rows,
      { ...groups[0], currency: 'USD', amount: 0.1 },
      { ...groups[1], currency: 'USD', amount: 0.2 },
      { ...groups[0], month: '2026-11', amount: 999 },
    ],
    'Tổng chi theo danh mục tháng 12 năm 2026',
    now,
  )!;
  expect(
    result.categorySpending.filter((row) => row.currency === 'VND'),
  ).toHaveLength(13);
  expect(result.message).toContain('12 VND');
  expect(result.message).toContain('0,3 USD');
  expect(result.message).not.toContain('999');
  expect(result.message).not.toContain('đang được cập nhật');
});
it('does not display a breakdown that disagrees with the aggregate', () => {
  const result = reply(
    totals,
    [groups[0]],
    'Tháng này tôi chi bao nhiêu?',
    now,
  )!;
  expect(result.message).toContain('569.000 VND');
  expect(result.message).toContain('Chi tiết danh mục đang được cập nhật.');
  expect(result.categorySpending).toEqual([]);
});
it('uses Vietnam calendar for previous month across a year boundary and handles an empty month', () => {
  const result = reply(
    totals,
    groups,
    'Tháng trước tôi chi bao nhiêu?',
    new Date('2026-12-31T18:00:00Z'),
  )!;
  expect(result.message).toContain('tháng 12 năm 2026');
  expect(reply([], [], 'Tháng này tôi chi bao nhiêu?', now)?.message).toBe(
    'Chưa có dữ liệu thu chi trong tháng 12 năm 2026.',
  );
});
it('summarizes income independently of expenses', () => {
  const result = reply(
    totals,
    [
      {
        ...groups[0],
        direction: 'INCOME',
        category: 'Lương',
        amount: 15000000,
      },
    ],
    'Tổng thu nhập tháng này bao nhiêu?',
    now,
  )!;
  expect(result.message).toContain('thu tổng cộng 15.000.000 VND');
  expect(result.message).toContain('Chưa phân loại: 0 VND');
  expect(result.categorySpending).toEqual([]);
});
it.each([
  'Thêm tiền ăn sáng 30 nghìn',
  'Ghi chi 30 nghìn tháng này',
  'Hóa đơn điện tháng này tăng vì sao?',
  'Dự báo chi tháng này bao nhiêu?',
  'Tháng 13 tôi chi bao nhiêu?',
  'Chi tiết từng giao dịch tháng này theo danh mục',
])('leaves other intents to the existing handlers: %s', (question) => {
  expect(reply(totals, groups, question, now)).toBeNull();
});
