import { HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import {
  PublicBookingRateLimitService,
  type PublicBookingRedisClient,
} from './public-booking-rate-limit.service';

describe('PublicBookingRateLimitService', () => {
  it('uses one atomic Redis script with expiring hashed global, client, slug and pair keys', async () => {
    const redis = redisFixture(1);
    const service = new PublicBookingRateLimitService(redis.client);

    await service.consume('203.0.113.10', 'casa-ana', 'availability');

    expect(redis.eval).toHaveBeenCalledTimes(1);
    const [, keyCount, ...arguments_] = redis.eval.mock.calls[0] as unknown as [
      string,
      number,
      ...string[],
    ];
    expect(keyCount).toBe(4);
    expect(arguments_.slice(0, 4)).toHaveLength(4);
    expect(arguments_.slice(0, 4).join(':')).not.toContain('203.0.113.10');
    expect(arguments_.slice(0, 4).join(':')).not.toContain('casa-ana');
    expect(arguments_).toContain('60000');
  });

  it('returns HTTP 429 when the distributed script rejects the request', async () => {
    const redis = redisFixture(0);
    const service = new PublicBookingRateLimitService(redis.client);

    await expect(
      service.consume('203.0.113.10', 'casa-ana', 'reservations'),
    ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS });
  });

  it('fails closed with an explicit 503 when Redis is unavailable', async () => {
    const redis = redisFixture(new Error('redis unavailable'));
    const service = new PublicBookingRateLimitService(redis.client);

    await expect(
      service.consume('203.0.113.10', 'casa-ana', 'profile'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('closes its Redis connection during module shutdown', async () => {
    const redis = redisFixture(1);
    const service = new PublicBookingRateLimitService(redis.client);

    await service.onModuleDestroy();

    expect(redis.quit).toHaveBeenCalledTimes(1);
  });
});

function redisFixture(result: number | Error) {
  const eval_ = jest.fn(() => {
    if (result instanceof Error) return Promise.reject(result);
    return Promise.resolve(result);
  });
  const quit = jest.fn(() => Promise.resolve('OK'));
  const client = {
    eval: eval_,
    quit,
    on: jest.fn(),
  } as unknown as PublicBookingRedisClient;
  return { client, eval: eval_, quit };
}
