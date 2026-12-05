import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DeleteWalletDto } from './wallet-snapshot.dto';

const errorsFor = (body: object) =>
  validate(plainToInstance(DeleteWalletDto, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

describe('DeleteWalletDto', () => {
  it('accepts an online delete without an offline snapshot', async () => {
    await expect(errorsFor({})).resolves.toHaveLength(0);
  });

  it('accepts a valid offline snapshot', async () => {
    await expect(
      errorsFor({
        offline_expected: {
          name: 'Ví du lịch',
          wallet_type: 'CASH',
          currency: 'VND',
          balance: '0',
        },
      }),
    ).resolves.toHaveLength(0);
  });

  it('rejects an invalid offline snapshot', async () => {
    const errors = await errorsFor({
      offline_expected: { name: 'Ví du lịch', wallet_type: 'CASH' },
    });
    expect(errors).not.toHaveLength(0);
  });
});
