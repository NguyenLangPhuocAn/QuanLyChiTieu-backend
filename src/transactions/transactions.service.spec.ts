/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { CurrencyService } from '../currency/currency.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { TransactionsService, toCalendarDay } from './transactions.service';
import { TransactionType } from './dto/create-transaction.dto';
import ExcelJS from 'exceljs';

const createPrismaMock = () => {
  const tx = {
    $queryRaw: jest.fn(),
    transactions: {
      create: jest.fn(),
      update: jest.fn(),
      findUnique: jest.fn(),
    },
    notifications: {
      create: jest.fn().mockResolvedValue({ id: 91 }),
      update: jest.fn(),
    },
    wallets: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    transaction_tags: {
      deleteMany: jest.fn(),
    },
  };

  return {
    tx,
    loan_debts: { findFirst: jest.fn().mockResolvedValue(null) },
    loan_debt_payments: { findFirst: jest.fn().mockResolvedValue(null) },
    users: {
      findUnique: jest.fn(),
    },
    categories: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    transactions: {
      findUnique: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn(),
    },
    notifications: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 501 }),
      update: jest.fn(),
    },
    wallets: {
      update: jest.fn(),
      findMany: jest.fn(),
    },
    transaction_tags: {
      deleteMany: jest.fn(),
    },
    tags: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
};

describe('TransactionsService', () => {
  it('imports normal transactions and receipt items from an exported workbook', async () => {
    const prisma = createPrismaMock();
    prisma.wallets.findMany.mockResolvedValue([
      { id: 2, name: 'Tiền mặt', currency: 'VND' },
    ]);
    prisma.categories.findMany.mockResolvedValue([
      { id: 3, name: 'Di chuyển', type: 'EXPENSE' },
    ]);
    prisma.transactions.findMany.mockResolvedValue([]);
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {} as CurrencyService,
      {} as NotificationsService,
    );
    const create = jest.spyOn(service, 'create').mockResolvedValue({} as never);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Giao dịch');
    sheet.addRow([
      'Mã giao dịch',
      'Ngày',
      'Loại',
      'Ví',
      'Danh mục',
      'Số tiền gốc',
      'Tiền tệ gốc',
      'Hashtag',
      'Ghi chú',
      'Nhóm giao dịch',
      'Mã ví',
      'Mã danh mục',
    ]);
    sheet.addRow([
      44,
      new Date('2026-10-01T08:00:00.000Z'),
      'Chi',
      'Tiền mặt',
      'Di chuyển',
      125000,
      'VND',
      '#grab',
      'Grab đi làm',
      'Thu/chi thông thường',
      2,
      3,
    ]);
    const details = workbook.addWorksheet('Chi tiết hóa đơn');
    details.addRow(['Mã giao dịch', 'Tên món/nội dung', 'Thành tiền']);
    details.addRow([44, 'Chuyến đi', 125000]);
    const buffer = await workbook.xlsx.writeBuffer();

    await expect(
      service.importExcel(7, Buffer.from(buffer), false, new Set([2])),
    ).resolves.toMatchObject({ created: 1, skipped: 0, failed: 0 });
    expect(create).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        wallet_id: 2,
        category_id: 3,
        amount: '125000.00',
        note: 'Grab đi làm',
        tags: ['grab'],
        receipt_items: [{ name: 'Chuyến đi', amount: 125000 }],
        transaction_date: '2026-10-01',
      }),
    );

    create.mockClear();
    await expect(
      service.importExcel(7, Buffer.from(buffer), false, new Set([99])),
    ).resolves.toMatchObject({ created: 0, skipped: 1, failed: 0 });
    expect(create).not.toHaveBeenCalled();
  });

  it('previews an Excel import without creating transactions', async () => {
    const prisma = createPrismaMock();
    prisma.wallets.findMany.mockResolvedValue([
      { id: 2, name: 'Tiền mặt', currency: 'VND' },
    ]);
    prisma.categories.findMany.mockResolvedValue([
      { id: 3, name: 'Di chuyển', type: 'EXPENSE' },
    ]);
    prisma.transactions.findMany.mockResolvedValue([]);
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {} as CurrencyService,
      {} as NotificationsService,
    );
    const create = jest.spyOn(service, 'create');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Giao dịch');
    sheet.addRow([
      'Ngày',
      'Loại',
      'Ví',
      'Danh mục',
      'Số tiền gốc',
      'Tiền tệ gốc',
      'Ghi chú',
      'Nhóm giao dịch',
      'Mã ví',
      'Mã danh mục',
    ]);
    sheet.addRow([
      new Date('2026-10-17T08:00:00.000Z'),
      'Chi',
      'Tiền mặt',
      'Di chuyển',
      45000,
      'VND',
      'Đi xe',
      'Thu/chi thông thường',
      2,
      3,
    ]);
    const buffer = await workbook.xlsx.writeBuffer();

    await expect(
      service.previewExcel(7, Buffer.from(buffer)),
    ).resolves.toMatchObject({
      totalRows: 1,
      ready: 1,
      duplicates: 0,
      invalid: 0,
      rows: [expect.objectContaining({ row: 2, status: 'READY' })],
    });
    expect(create).not.toHaveBeenCalled();
    expect(prisma.notifications.create).not.toHaveBeenCalled();
  });

  it('undoes only transactions recorded in the selected Excel batch', async () => {
    const prisma = createPrismaMock();
    prisma.notifications.findFirst.mockResolvedValue({
      id: 501,
      message: JSON.stringify({ transactionIds: [10, 11] }),
    });
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {} as CurrencyService,
      {} as NotificationsService,
    );
    const remove = jest.spyOn(service, 'remove').mockResolvedValue({} as never);

    await expect(service.undoExcelImport(7, 501)).resolves.toMatchObject({
      batchId: 501,
      removed: 2,
      failed: 0,
    });
    expect(remove.mock.calls).toEqual([
      [7, 11],
      [7, 10],
    ]);
    expect(prisma.notifications.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 501 },
        data: expect.objectContaining({
          source_type: 'EXCEL_IMPORT_BATCH_UNDONE',
        }),
      }),
    );
  });

  it.each(['opening', 'payment'] as const)(
    'blocks deleting a loan %s transaction from the regular ledger',
    async (kind) => {
      const prisma = createPrismaMock();
      prisma.transactions.findUnique.mockResolvedValue({
        id: 10,
        wallet_id: 2,
        amount: new Prisma.Decimal(100),
      });
      prisma.$queryRaw.mockResolvedValue([
        { id: 2, user_id: 7, currency: 'VND' },
      ]);
      (kind === 'opening'
        ? prisma.loan_debts
        : prisma.loan_debt_payments
      ).findFirst.mockResolvedValue({ id: 4 });
      const service = new TransactionsService(
        prisma as unknown as PrismaService,
        {} as CurrencyService,
        {} as NotificationsService,
      );
      await expect(service.remove(7, 10)).rejects.toThrow('mục Vay và nợ');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );
  it('rejects a save when the wallet currency or active state changed during processing', async () => {
    const prisma = createPrismaMock();
    prisma.$queryRaw.mockResolvedValue([
      { id: 2, user_id: 7, currency: 'USD' },
    ]);
    prisma.users.findUnique.mockResolvedValue({ currency_default: 'VND' });
    prisma.tx.transactions.create.mockResolvedValue({ id: 10 });
    prisma.tx.wallets.updateMany.mockResolvedValue({ count: 0 });
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {
        normalizeCurrency: (value: string) => value,
        convertAmount: jest.fn().mockResolvedValue({
          amount: 250000,
          rate: 25000,
          toCurrency: 'VND',
        }),
      } as unknown as CurrencyService,
      {} as NotificationsService,
    );
    await expect(
      service.create(7, {
        wallet_id: 2,
        amount: '10',
        type: TransactionType.INCOME,
      }),
    ).rejects.toThrow('Ví vừa thay đổi');
    expect(prisma.tx.wallets.updateMany).toHaveBeenCalledWith({
      where: {
        id: 2,
        user_id: 7,
        currency: 'USD',
        deleted_at: null,
        OR: [{ is_active: true }, { is_active: null }],
      },
      data: { balance: { increment: new Prisma.Decimal(10) } },
    });
  });
  it('does not reverse an old amount if a transaction changed before deletion acquired its lock', async () => {
    const prisma = createPrismaMock();
    const old = {
      id: 10,
      wallet_id: 2,
      category_id: 3,
      amount: new Prisma.Decimal(-100),
    };
    prisma.transactions.findUnique.mockResolvedValue(old);
    prisma.$queryRaw.mockResolvedValue([
      { id: 2, user_id: 7, currency: 'VND' },
    ]);
    prisma.tx.$queryRaw.mockResolvedValue([
      { ...old, amount: new Prisma.Decimal(-200) },
    ]);
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {} as CurrencyService,
      {} as NotificationsService,
    );
    await expect(service.remove(7, 10)).rejects.toThrow(
      'Giao dịch vừa được thay đổi',
    );
    expect(prisma.tx.wallets.updateMany).not.toHaveBeenCalled();
    expect(prisma.tx.transaction_tags.deleteMany).not.toHaveBeenCalled();
  });

  it('does not change balances if another request already deleted the transaction', async () => {
    const prisma = createPrismaMock();
    prisma.transactions.findUnique.mockResolvedValue({
      id: 10,
      wallet_id: 2,
      category_id: 3,
      amount: new Prisma.Decimal(-100),
    });
    prisma.$queryRaw.mockResolvedValue([
      { id: 2, user_id: 7, currency: 'VND' },
    ]);
    prisma.tx.$queryRaw.mockResolvedValue([]);
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {} as CurrencyService,
      {} as NotificationsService,
    );
    await expect(service.remove(7, 10)).rejects.toThrow('Giao dịch đã bị xóa');
    expect(prisma.tx.wallets.updateMany).not.toHaveBeenCalled();
  });
  it('combines both note fields with the loan filter instead of dropping a condition', async () => {
    const prisma = createPrismaMock();
    prisma.$queryRaw.mockResolvedValue([{ id: 3, currency: 'VND' }]);
    prisma.categories.findMany.mockResolvedValue([{ id: 8 }]);
    prisma.transactions.findMany.mockResolvedValue([]);
    prisma.users.findUnique.mockResolvedValue({ currency_default: 'VND' });
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      { normalizeCurrency: (value: string) => value } as CurrencyService,
      {} as NotificationsService,
    );
    await service.findAll(7, {
      cashFlow: 'loan_debt',
      q: ' học phí ',
      note: 'tháng 9',
    });
    expect(prisma.transactions.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          wallet_id: { in: [3] },
          AND: [
            { category_id: { in: [8] } },
            { note: { contains: 'học phí' } },
            { note: { contains: 'tháng 9' } },
          ],
        }),
      }),
    );
  });
  it.each([false, true])(
    'stores the original currency and conversion snapshot even if notification fails (%s)',
    async (notificationFails) => {
      const prisma = createPrismaMock();
      const currencyService = {
        normalizeCurrency: jest.fn((value?: string | null) => value ?? 'VND'),
        convertAmount: jest.fn().mockResolvedValue({
          amount: 254000,
          rate: 25400,
          fromCurrency: 'USD',
          toCurrency: 'VND',
        }),
      };
      const notificationsService = {
        createBudgetAlertsForWallet: jest.fn(),
      };
      if (notificationFails)
        notificationsService.createBudgetAlertsForWallet.mockRejectedValue(
          new Error('notification unavailable'),
        );
      const createdTransaction = {
        id: 10,
        wallet_id: 2,
        category_id: 3,
        amount: new Prisma.Decimal(-10),
        note: 'Coffee',
        receipt_image: null,
        transaction_date: new Date('2026-05-23T00:00:00.000Z'),
        created_at: new Date('2026-05-23T01:00:00.000Z'),
        currency: 'USD',
        converted_amount: new Prisma.Decimal(254000),
        converted_currency: 'VND',
        exchange_rate_used: new Prisma.Decimal(25400),
      };

      prisma.$queryRaw.mockResolvedValue([
        { id: 2, user_id: 7, currency: 'USD' },
      ]);
      prisma.users.findUnique
        .mockResolvedValueOnce({ role: 'BASIC' })
        .mockResolvedValueOnce({ currency_default: 'VND' })
        .mockResolvedValueOnce({ currency_default: 'VND' });
      prisma.categories.findFirst.mockResolvedValue({
        id: 3,
        name: 'Food',
        type: 'EXPENSE',
        icon: null,
      });
      prisma.categories.findMany.mockResolvedValue([
        { id: 3, name: 'Food', type: 'EXPENSE', icon: null },
      ]);
      prisma.tx.transactions.create.mockResolvedValue(createdTransaction);

      const service = new TransactionsService(
        prisma as unknown as PrismaService,
        currencyService as unknown as CurrencyService,
        notificationsService as unknown as NotificationsService,
      );

      await service.create(7, {
        wallet_id: 2,
        category_id: 3,
        amount: '10',
        note: 'Coffee',
        receipt_items: [
          { name: 'Coffee', amount: 7 },
          { name: 'Tax', amount: 2 },
        ],
        transaction_date: '2026-05-23',
      });

      expect(prisma.tx.transactions.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          amount: new Prisma.Decimal(-10),
          currency: 'USD',
          converted_amount: new Prisma.Decimal(254000),
          converted_currency: 'VND',
          exchange_rate_used: new Prisma.Decimal(25400),
          receipt_items: [
            { name: 'Coffee', amount: 7 },
            { name: 'Tax', amount: 2 },
          ],
        }),
        select: expect.any(Object),
      });
      expect(prisma.tx.wallets.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({ id: 2, user_id: 7, deleted_at: null }),
        data: { balance: { increment: new Prisma.Decimal(-10) } },
      });
    },
  );

  it('stores a private idempotency key for a bank notification', async () => {
    const prisma = createPrismaMock();
    const currencyService = {
      normalizeCurrency: jest.fn((value?: string | null) => value ?? 'VND'),
      convertAmount: jest.fn().mockResolvedValue({
        amount: 30000,
        rate: 1,
        fromCurrency: 'VND',
        toCurrency: 'VND',
      }),
    };
    prisma.$queryRaw.mockResolvedValue([
      { id: 2, user_id: 7, currency: 'VND' },
    ]);
    prisma.users.findUnique
      .mockResolvedValueOnce({ role: 'BASIC' })
      .mockResolvedValueOnce({ currency_default: 'VND' })
      .mockResolvedValueOnce({ currency_default: 'VND' });
    prisma.categories.findFirst.mockResolvedValue({
      id: 3,
      name: 'Ăn uống',
      type: 'EXPENSE',
      icon: null,
    });
    prisma.categories.findMany.mockResolvedValue([
      { id: 3, name: 'Ăn uống', type: 'EXPENSE', icon: null },
    ]);
    prisma.tx.transactions.create.mockResolvedValue({
      id: 10,
      wallet_id: 2,
      category_id: 3,
      amount: new Prisma.Decimal(-30000),
      currency: 'VND',
      converted_amount: new Prisma.Decimal(-30000),
      converted_currency: 'VND',
      exchange_rate_used: new Prisma.Decimal(1),
      note: 'Từ ngân hàng',
      receipt_image: null,
      receipt_items: null,
      transaction_date: new Date('2026-10-07T08:30:00.000Z'),
      created_at: new Date('2026-10-07T08:31:00.000Z'),
    });
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      currencyService as unknown as CurrencyService,
      {
        createBudgetAlertsForWallet: jest.fn(),
      } as unknown as NotificationsService,
    );
    const fingerprint = 'a'.repeat(64);

    await service.create(7, {
      wallet_id: 2,
      category_id: 3,
      amount: '30000',
      type: TransactionType.EXPENSE,
      note: 'Từ ngân hàng',
      transaction_date: '2026-10-07',
      source: 'BANK_NOTIFICATION',
      source_ref: fingerprint,
    });

    expect(prisma.tx.notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          user_id: 7,
          source_type: 'BANK_NOTIFICATION_IMPORT',
          dedupe_key: `bank:${fingerprint}`,
          message: expect.stringMatching(/^[a-f0-9]{64}$/),
          deleted_at: expect.any(Date),
        }),
      }),
    );
    expect(prisma.tx.notifications.update).toHaveBeenCalledWith({
      where: { id: 91 },
      data: { source_id: 10 },
    });
  });

  it('returns the existing transaction without changing the balance for a repeated bank notification', async () => {
    const prisma = createPrismaMock();
    const fingerprint = 'b'.repeat(64);
    const payload = {
      wallet_id: 2,
      category_id: 3,
      amount: '30000',
      type: TransactionType.EXPENSE,
      note: 'Từ ngân hàng',
      transaction_date: '2026-10-07',
      source: 'BANK_NOTIFICATION' as const,
      source_ref: fingerprint,
    };
    const payloadHash = createHash('sha256')
      .update(
        JSON.stringify({
          wallet_id: payload.wallet_id,
          category_id: payload.category_id,
          amount: payload.amount,
          type: payload.type,
          note: payload.note,
          transaction_date: payload.transaction_date,
          receipt_image: null,
          receipt_items: null,
          tags: [],
          source: payload.source,
        }),
      )
      .digest('hex');
    prisma.notifications.findFirst.mockResolvedValue({
      message: payloadHash,
      source_id: 10,
    });
    prisma.transactions.findUnique.mockResolvedValue({
      id: 10,
      wallet_id: 2,
      category_id: 3,
      amount: new Prisma.Decimal(-30000),
      currency: 'VND',
      converted_amount: new Prisma.Decimal(-30000),
      converted_currency: 'VND',
      exchange_rate_used: new Prisma.Decimal(1),
      note: payload.note,
      receipt_image: null,
      receipt_items: null,
      transaction_date: new Date('2026-10-07T00:00:00.000Z'),
      created_at: new Date('2026-10-07T08:31:00.000Z'),
    });
    prisma.$queryRaw.mockResolvedValue([
      { id: 2, user_id: 7, currency: 'VND' },
    ]);
    prisma.users.findUnique.mockResolvedValue({ currency_default: 'VND' });
    prisma.categories.findMany.mockResolvedValue([
      { id: 3, name: 'Ăn uống', type: 'EXPENSE', icon: null },
    ]);
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {
        normalizeCurrency: (value?: string | null) => value ?? 'VND',
      } as CurrencyService,
      {} as NotificationsService,
    );

    const result = await service.create(7, payload);

    expect(result).toEqual(expect.objectContaining({ id: 10 }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.tx.wallets.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a reused bank notification key when its payload changed', async () => {
    const prisma = createPrismaMock();
    prisma.notifications.findFirst.mockResolvedValue({
      message: 'c'.repeat(64),
      source_id: 10,
    });
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {} as CurrencyService,
      {} as NotificationsService,
    );

    await expect(
      service.create(7, {
        wallet_id: 2,
        category_id: 3,
        amount: '99000',
        type: TransactionType.EXPENSE,
        note: 'Nội dung đã thay đổi',
        transaction_date: '2026-10-07',
        source: 'BANK_NOTIFICATION',
        source_ref: 'd'.repeat(64),
      }),
    ).rejects.toThrow('đã được xử lý với nội dung khác');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('uses a client request id to make an offline retry idempotent', async () => {
    const prisma = createPrismaMock();
    const payload = {
      wallet_id: 2,
      category_id: 3,
      amount: '45000',
      type: TransactionType.EXPENSE,
      note: 'Bản nháp ngoại tuyến',
      transaction_date: '2026-10-17',
      tags: ['offline'],
      client_request_id: 'offline_20261017_abcdef123456',
    };
    const payloadHash = createHash('sha256')
      .update(
        JSON.stringify({
          wallet_id: payload.wallet_id,
          category_id: payload.category_id,
          amount: payload.amount,
          type: payload.type,
          note: payload.note,
          transaction_date: payload.transaction_date,
          receipt_image: null,
          receipt_items: null,
          tags: payload.tags,
          source: null,
        }),
      )
      .digest('hex');
    prisma.notifications.findFirst.mockResolvedValue({
      message: payloadHash,
      source_id: 10,
    });
    prisma.transactions.findUnique.mockResolvedValue({
      id: 10,
      wallet_id: 2,
      category_id: 3,
      amount: new Prisma.Decimal(-45000),
      currency: 'VND',
      converted_amount: new Prisma.Decimal(-45000),
      converted_currency: 'VND',
      exchange_rate_used: new Prisma.Decimal(1),
      note: payload.note,
      receipt_image: null,
      receipt_items: null,
      transaction_date: new Date('2026-10-17T00:00:00.000Z'),
      created_at: new Date('2026-10-17T00:00:01.000Z'),
    });
    prisma.$queryRaw.mockResolvedValue([
      { id: 2, user_id: 7, currency: 'VND' },
    ]);
    prisma.users.findUnique.mockResolvedValue({ currency_default: 'VND' });
    prisma.categories.findMany.mockResolvedValue([
      { id: 3, name: 'Ăn uống', type: 'EXPENSE', icon: null },
    ]);
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {
        normalizeCurrency: (value?: string | null) => value ?? 'VND',
      } as CurrencyService,
      {} as NotificationsService,
    );

    const result = await service.create(7, payload);

    expect(result).toEqual(expect.objectContaining({ id: 10 }));
    expect(prisma.notifications.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          dedupe_key: `client:${payload.client_request_id}`,
          source_type: 'CLIENT_TRANSACTION_REQUEST',
        }),
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not recompute conversion snapshot when only updating the note', async () => {
    const prisma = createPrismaMock();
    const currencyService = {
      normalizeCurrency: jest.fn((value?: string | null) => value ?? 'VND'),
      convertAmount: jest.fn(),
    };
    const notificationsService = {
      createBudgetAlertsForWallet: jest.fn(),
    };
    const currentTransaction = {
      id: 10,
      wallet_id: 2,
      category_id: 3,
      amount: new Prisma.Decimal(-10),
      note: 'Coffee',
      receipt_image: 'receipt-existing.jpg',
      transaction_date: new Date('2026-05-23T00:00:00.000Z'),
      created_at: new Date('2026-05-23T01:00:00.000Z'),
      currency: 'USD',
      converted_amount: new Prisma.Decimal(254000),
      converted_currency: 'VND',
      exchange_rate_used: new Prisma.Decimal(25400),
    };
    const updatedTransaction = {
      ...currentTransaction,
      note: 'Coffee with friend',
    };

    prisma.transactions.findUnique.mockResolvedValue(currentTransaction);
    prisma.tx.$queryRaw.mockResolvedValue([currentTransaction]);
    prisma.$queryRaw
      .mockResolvedValueOnce([{ id: 2, user_id: 7, currency: 'USD' }])
      .mockResolvedValueOnce([{ id: 2, user_id: 7, currency: 'USD' }])
      .mockResolvedValueOnce([]);
    prisma.users.findUnique
      .mockResolvedValueOnce({ role: 'BASIC' })
      .mockResolvedValueOnce({ currency_default: 'VND' });
    prisma.categories.findFirst.mockRejectedValue(
      new Error('Inactive historic category must not be looked up'),
    );
    prisma.categories.findMany.mockResolvedValue([
      { id: 3, name: 'Food', type: 'EXPENSE', icon: null },
    ]);
    prisma.tx.transactions.update.mockResolvedValue(updatedTransaction);

    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      currencyService as unknown as CurrencyService,
      notificationsService as unknown as NotificationsService,
    );

    await service.update(7, 10, {
      note: 'Coffee with friend',
      receipt_image: undefined,
    });

    expect(currencyService.convertAmount).not.toHaveBeenCalled();
    expect(prisma.categories.findFirst).not.toHaveBeenCalled();
    expect(prisma.tx.transactions.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: expect.objectContaining({
        note: 'Coffee with friend',
        currency: undefined,
        converted_amount: undefined,
        converted_currency: undefined,
        exchange_rate_used: undefined,
        receipt_image: undefined,
      }),
      select: expect.any(Object),
    });
  });

  it('rejects a stale offline edit under the transaction lock before changing the balance', async () => {
    const prisma = createPrismaMock();
    const row = {
      id: 10,
      wallet_id: 2,
      category_id: 3,
      amount: new Prisma.Decimal(-79000),
      note: 'Đã sửa trên máy khác',
      receipt_image: null,
      receipt_items: null,
      transaction_date: new Date('2026-11-13T00:00:00.000Z'),
    };
    prisma.transactions.findUnique.mockResolvedValue(row);
    prisma.tx.transactions.findUnique.mockResolvedValue(row);
    prisma.tx.$queryRaw.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    prisma.$queryRaw.mockResolvedValue([
      { id: 2, user_id: 7, currency: 'VND' },
    ]);
    prisma.categories.findFirst.mockResolvedValue({ id: 3, type: 'EXPENSE' });
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {
        normalizeCurrency: (value?: string | null) => value ?? 'VND',
      } as CurrencyService,
      {} as NotificationsService,
    );
    await expect(
      service.update(7, 10, {
        note: 'Nội dung trên máy',
        offline_expected: {
          id: 10,
          walletId: 2,
          categoryId: 3,
          amount: '79000.00',
          type: 'EXPENSE',
          note: 'Bản cũ',
          date: '2026-11-13',
          receiptImage: null,
          receiptItems: [],
          tags: [],
        },
      }),
    ).rejects.toThrow('đã thay đổi');
    expect(prisma.tx.transactions.update).not.toHaveBeenCalled();
    expect(prisma.tx.wallets.updateMany).not.toHaveBeenCalled();
  });

  it('updates wallet balance correctly when changing an expense to income', async () => {
    const prisma = createPrismaMock();
    const currencyService = {
      normalizeCurrency: jest.fn((value?: string | null) => value ?? 'VND'),
      convertAmount: jest.fn().mockResolvedValue({
        amount: 500,
        rate: 1,
        fromCurrency: 'VND',
        toCurrency: 'VND',
      }),
    };
    const notificationsService = {
      createBudgetAlertsForWallet: jest.fn(),
    };
    const currentTransaction = {
      id: 10,
      wallet_id: 2,
      category_id: 3,
      amount: new Prisma.Decimal(-500),
      note: 'Wrong category',
      receipt_image: null,
      transaction_date: new Date('2026-05-23T00:00:00.000Z'),
      created_at: new Date('2026-05-23T01:00:00.000Z'),
      currency: 'VND',
      converted_amount: new Prisma.Decimal(-500),
      converted_currency: 'VND',
      exchange_rate_used: new Prisma.Decimal(1),
    };
    const updatedTransaction = {
      ...currentTransaction,
      category_id: 4,
      amount: new Prisma.Decimal(500),
      converted_amount: new Prisma.Decimal(500),
    };

    prisma.transactions.findUnique.mockResolvedValue(currentTransaction);
    prisma.tx.$queryRaw.mockResolvedValue([currentTransaction]);
    prisma.$queryRaw
      .mockResolvedValueOnce([{ id: 2, user_id: 7, currency: 'VND' }])
      .mockResolvedValueOnce([{ id: 2, user_id: 7, currency: 'VND' }])
      .mockResolvedValueOnce([]);
    prisma.users.findUnique
      .mockResolvedValueOnce({ role: 'BASIC' })
      .mockResolvedValueOnce({ currency_default: 'VND' });
    prisma.categories.findFirst.mockResolvedValue({
      id: 4,
      name: 'Salary',
      type: 'INCOME',
      icon: null,
    });
    prisma.categories.findMany.mockResolvedValue([
      { id: 4, name: 'Salary', type: 'INCOME', icon: null },
    ]);
    prisma.tx.transactions.update.mockResolvedValue(updatedTransaction);

    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      currencyService as unknown as CurrencyService,
      notificationsService as unknown as NotificationsService,
    );

    await service.update(7, 10, {
      category_id: 4,
      type: TransactionType.INCOME,
    });

    expect(prisma.tx.wallets.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 2, user_id: 7, deleted_at: null }),
      data: {
        balance: {
          increment: new Prisma.Decimal(1000),
        },
      },
    });
    expect(prisma.tx.transactions.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: expect.objectContaining({
        category_id: 4,
        amount: new Prisma.Decimal(500),
        currency: 'VND',
        converted_amount: new Prisma.Decimal(500),
        converted_currency: 'VND',
        exchange_rate_used: new Prisma.Decimal(1),
      }),
      select: expect.any(Object),
    });
    expect(
      notificationsService.createBudgetAlertsForWallet,
    ).toHaveBeenCalledWith(7, 2);
  });

  it('summarizes paginated transactions in the user display currency', async () => {
    const prisma = createPrismaMock();
    const currencyService = {
      normalizeCurrency: jest.fn((value?: string | null) =>
        (value ?? 'VND').toUpperCase(),
      ),
      convertAmount: jest.fn(),
    };
    const notificationsService = {
      createBudgetAlertsForWallet: jest.fn(),
    };
    const usdExpense = {
      id: 10,
      wallet_id: 2,
      category_id: null,
      amount: new Prisma.Decimal(-10),
      currency: 'USD',
      converted_amount: new Prisma.Decimal(254000),
      converted_currency: 'VND',
      exchange_rate_used: new Prisma.Decimal(25400),
      note: 'Coffee',
      receipt_image: null,
      transaction_date: new Date('2026-05-23T00:00:00.000Z'),
      created_at: new Date('2026-05-23T01:00:00.000Z'),
    };
    const vndIncome = {
      id: 11,
      wallet_id: 3,
      category_id: null,
      amount: new Prisma.Decimal(5000000),
      currency: 'VND',
      converted_amount: new Prisma.Decimal(5000000),
      converted_currency: 'VND',
      exchange_rate_used: new Prisma.Decimal(1),
      note: 'Salary',
      receipt_image: null,
      transaction_date: new Date('2026-05-24T00:00:00.000Z'),
      created_at: new Date('2026-05-24T01:00:00.000Z'),
    };

    prisma.$queryRaw
      .mockResolvedValueOnce([
        { id: 2, currency: 'USD' },
        { id: 3, currency: 'VND' },
      ])
      .mockResolvedValueOnce([]);
    prisma.transactions.findMany
      .mockResolvedValueOnce([usdExpense])
      .mockResolvedValueOnce([usdExpense, vndIncome]);
    prisma.transactions.count.mockResolvedValue(2);
    prisma.transactions.aggregate.mockResolvedValue({
      _sum: { amount: new Prisma.Decimal(4999990) },
    });
    prisma.users.findUnique
      .mockResolvedValueOnce({ currency_default: 'VND' })
      .mockResolvedValueOnce({ currency_default: 'VND' });
    prisma.categories.findMany.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      currencyService as unknown as CurrencyService,
      notificationsService as unknown as NotificationsService,
    );

    const result = await service.findAll(7, { page: 1, limit: 1 });

    expect(result).toMatchObject({
      meta: {
        total: 2,
        income: 5000000,
        expense: 254000,
        net: 4746000,
      },
    });
    expect(currencyService.convertAmount).not.toHaveBeenCalled();
  });

  it('filters paginated results to normal cash flow when requested', async () => {
    const prisma = createPrismaMock();
    const currencyService = {
      normalizeCurrency: jest.fn((value?: string | null) => value ?? 'VND'),
      convertAmount: jest.fn(),
    };
    const notificationsService = {
      createBudgetAlertsForWallet: jest.fn(),
    };

    prisma.$queryRaw
      .mockResolvedValueOnce([{ id: 3, currency: 'VND' }])
      .mockResolvedValueOnce([]);
    prisma.transactions.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    prisma.transactions.count.mockResolvedValue(0);
    prisma.users.findUnique
      .mockResolvedValueOnce({ currency_default: 'VND' })
      .mockResolvedValueOnce({ currency_default: 'VND' });
    prisma.categories.findMany.mockResolvedValue([{ id: 1 }, { id: 2 }]);

    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      currencyService as unknown as CurrencyService,
      notificationsService as unknown as NotificationsService,
    );

    await service.findAll(7, { page: 1, limit: 10, cashFlow: 'normal' });

    const expectedNormalCashFlowFilter = [
      { category_id: null },
      { category_id: { in: [1, 2] } },
    ];
    expect(prisma.transactions.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expectedNormalCashFlowFilter,
        }),
      }),
    );
    expect(prisma.transactions.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expectedNormalCashFlowFilter,
        }),
      }),
    );
  });
  it.each([
    ['31/02/2026', 'INVALID'],
    ['31/04/2026', 'INVALID'],
    ['29/02/2025', 'INVALID'],
    ['29/02/2024', 'READY'],
    ['31/02/2026 08:30', 'INVALID'],
    ['2026-02-31', 'INVALID'],
    ['2025-02-29T08:00:00Z', 'INVALID'],
    ['2024-02-29', 'READY'],
  ])('R2-12 validates Excel date %s as %s', async (date, status) => {
    const prisma = createPrismaMock();
    prisma.wallets.findMany.mockResolvedValue([
      { id: 2, name: 'Tiền mặt', currency: 'VND' },
    ]);
    prisma.categories.findMany.mockResolvedValue([
      { id: 3, name: 'Ăn uống', type: 'EXPENSE' },
    ]);
    prisma.transactions.findMany.mockResolvedValue([]);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Giao dịch');
    sheet.addRow([
      'Ngày',
      'Loại',
      'Ví',
      'Danh mục',
      'Số tiền gốc',
      'Tiền tệ gốc',
      'Ghi chú',
      'Nhóm giao dịch',
      'Mã ví',
      'Mã danh mục',
    ]);
    sheet.addRow([
      date,
      'Chi',
      'Tiền mặt',
      'Ăn uống',
      12000,
      'VND',
      'Bánh bao nóng',
      'Thu/chi thông thường',
      2,
      3,
    ]);
    const service = new TransactionsService(
      prisma as unknown as PrismaService,
      {} as CurrencyService,
      {} as NotificationsService,
    );
    const result = await service.previewExcel(
      7,
      Buffer.from(await workbook.xlsx.writeBuffer()),
    );
    expect(result.rows?.[0]?.status).toBe(status);
  });

  describe('toCalendarDay (BUG0712-02)', () => {
    it('giữ ngày lịch của mốc 00:00 UTC như ô ngày do ứng dụng xuất ra', () => {
      expect(toCalendarDay(new Date('2026-12-10T00:00:00.000Z'))).toBe(
        '2026-12-10',
      );
    });

    it('lấy ngày theo giờ máy cho ngày gõ tay dd/mm/yyyy', () => {
      expect(toCalendarDay(new Date(2026, 11, 10))).toBe('2026-12-10');
      expect(toCalendarDay(new Date(2026, 0, 5, 8, 30))).toBe('2026-01-05');
    });

    it('trả về đúng dạng YYYY-MM-DD mà hàm tạo giao dịch chấp nhận', () => {
      expect(toCalendarDay(new Date('2026-10-01T08:00:00.000Z'))).toMatch(
        /^\d{4}-\d{2}-\d{2}$/,
      );
    });
  });
});
