import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { createHash } from 'crypto';

type Kind = 'login' | 'forgot';
type Bucket = { count: number; expires: number };
const policies = {
  login: { ip: 30, email: 10, window: 60_000 },
  forgot: { ip: 10, email: 3, window: 15 * 60_000 },
};

@Injectable()
export class AuthRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxBuckets = 10_000;
  private cleanedAt = 0;

  consume(kind: Kind, ip: string, email: unknown): number {
    const now = Date.now();
    if (
      now - this.cleanedAt >= 60_000 ||
      this.buckets.size + 2 > this.maxBuckets
    ) {
      for (const [key, value] of this.buckets)
        if (value.expires <= now) this.buckets.delete(key);
      this.cleanedAt = now;
    }
    const policy = policies[kind];
    const digest = (value: string) =>
      createHash('sha256').update(value).digest('hex');
    const normalizedEmail =
      typeof email === 'string' ? email.trim().toLowerCase() : '';
    const keys = [
      { key: `${kind}:ip:${digest(ip)}`, limit: policy.ip },
      { key: `${kind}:email:${digest(normalizedEmail)}`, limit: policy.email },
    ];
    const entries = keys.map(({ key, limit }) => {
      const previous = this.buckets.get(key);
      return {
        key,
        limit,
        value:
          previous && previous.expires > now
            ? previous
            : { count: 0, expires: now + policy.window },
      };
    });
    const blocked = entries.filter((item) => item.value.count >= item.limit);
    if (blocked.length)
      return Math.max(
        1,
        ...blocked.map((item) => Math.ceil((item.value.expires - now) / 1000)),
      );
    const newKeys = entries.filter(
      (item) => !this.buckets.has(item.key),
    ).length;
    if (this.buckets.size + newKeys > this.maxBuckets) return 60;
    for (const item of entries)
      this.buckets.set(item.key, {
        ...item.value,
        count: item.value.count + 1,
      });
    return 0;
  }
}

function authorize(
  context: ExecutionContext,
  limiter: AuthRateLimiter,
  kind: Kind,
) {
  const request = context.switchToHttp().getRequest<{
    ip?: string;
    socket?: { remoteAddress?: string };
    body?: { email?: unknown };
  }>();
  // Express decides which proxies are trusted; never trust a raw forwarded header here.
  const retryAfter = limiter.consume(
    kind,
    request.ip ?? request.socket?.remoteAddress ?? 'unknown',
    request.body?.email,
  );
  if (retryAfter) {
    context
      .switchToHttp()
      .getResponse<{ setHeader(name: string, value: number): void }>()
      .setHeader('Retry-After', retryAfter);
    throw new HttpException(
      'Bạn đang thử quá nhiều lần. Vui lòng chờ và thử lại.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
  return true;
}

@Injectable()
export class LoginRateLimitGuard implements CanActivate {
  constructor(private readonly limiter: AuthRateLimiter) {}
  canActivate(context: ExecutionContext) {
    return authorize(context, this.limiter, 'login');
  }
}
@Injectable()
export class ForgotPasswordRateLimitGuard implements CanActivate {
  constructor(private readonly limiter: AuthRateLimiter) {}
  canActivate(context: ExecutionContext) {
    return authorize(context, this.limiter, 'forgot');
  }
}
