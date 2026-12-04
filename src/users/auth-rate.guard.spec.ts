import { AuthRateLimiter } from './auth-rate.guard';

describe('AuthRateLimiter policy', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps the email quota across IP changes and normalizes whitespace/case', () => {
    const limiter = new AuthRateLimiter();
    for (let index = 0; index < 10; index++)
      expect(
        limiter.consume('login', `192.0.2.${index}`, ' LINH@example.test '),
      ).toBe(0);
    expect(
      limiter.consume('login', '192.0.2.50', 'linh@example.test'),
    ).toBeGreaterThan(0);
    expect(limiter.consume('login', '192.0.2.50', 'lan@example.test')).toBe(0);
  });
  it('keeps independent policies and releases expired buckets', () => {
    let clock = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    const limiter = new AuthRateLimiter();
    for (let index = 0; index < 3; index++)
      expect(limiter.consume('forgot', '192.0.2.1', 'linh@example.test')).toBe(
        0,
      );
    expect(limiter.consume('forgot', '192.0.2.1', 'linh@example.test')).toBe(
      900,
    );
    expect(limiter.consume('login', '192.0.2.1', 'linh@example.test')).toBe(0);
    clock += 900_001;
    expect(limiter.consume('forgot', '192.0.2.1', 'linh@example.test')).toBe(0);
  });
  it('caps recovery requests by IP even across different emails', () => {
    const limiter = new AuthRateLimiter();
    for (let index = 0; index < 10; index++)
      expect(
        limiter.consume('forgot', '192.0.2.1', `linh${index}@example.test`),
      ).toBe(0);
    expect(
      limiter.consume('forgot', '192.0.2.1', 'lan@example.test'),
    ).toBeGreaterThan(0);
  });
  it('bounds stored buckets without evicting active quotas to admit unlimited new keys', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const limiter = new AuthRateLimiter();
    for (let index = 0; index < 5000; index++)
      expect(
        limiter.consume(
          'login',
          `address-${index}`,
          `linh${index}@example.test`,
        ),
      ).toBe(0);
    expect(
      limiter.consume('login', 'another-address', 'lan@example.test'),
    ).toBeGreaterThan(0);
    expect(limiter.consume('login', 'address-0', 'linh0@example.test')).toBe(0);
  });
});
