import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'crypto';

export const PUBLIC_BOOKING_REDIS_CLIENT = Symbol(
  'PUBLIC_BOOKING_REDIS_CLIENT',
);

export type PublicBookingRedisClient = {
  eval(
    script: string,
    numberOfKeys: number,
    ...arguments_: string[]
  ): Promise<unknown>;
  quit(): Promise<unknown>;
  on(event: 'error', listener: (error: Error) => void): unknown;
};

export type PublicBookingRoute = 'profile' | 'availability' | 'reservations';

const WINDOW_MS = 60_000;
const GLOBAL_LIMIT = 5_000;
const CLIENT_LIMIT = 120;
const SLUG_LIMIT = 300;
const ROUTE_LIMITS: Record<PublicBookingRoute, number> = {
  profile: 60,
  availability: 60,
  reservations: 10,
};

const RATE_LIMIT_SCRIPT = `
local function within_limit(key, limit, ttl)
  local count = redis.call('INCR', key)
  if count == 1 then redis.call('PEXPIRE', key, ttl) end
  return count <= limit
end

if not within_limit(KEYS[1], tonumber(ARGV[1]), tonumber(ARGV[5])) then return 0 end
if not within_limit(KEYS[2], tonumber(ARGV[2]), tonumber(ARGV[5])) then return 0 end
if not within_limit(KEYS[3], tonumber(ARGV[3]), tonumber(ARGV[5])) then return 0 end
if not within_limit(KEYS[4], tonumber(ARGV[4]), tonumber(ARGV[5])) then return 0 end
return 1
`;

@Injectable()
export class PublicBookingRateLimitService implements OnModuleDestroy {
  private readonly logger = new Logger(PublicBookingRateLimitService.name);

  constructor(
    @Inject(PUBLIC_BOOKING_REDIS_CLIENT)
    private readonly redis: PublicBookingRedisClient,
  ) {
    this.redis.on('error', (error) => {
      this.logger.error(
        `Public booking rate-limit Redis error: ${error.message}`,
      );
    });
  }

  async consume(
    clientAddress: string,
    restaurantSlug: string,
    route: PublicBookingRoute,
  ): Promise<void> {
    const clientDigest = digest(clientAddress);
    const slugDigest = digest(restaurantSlug);
    const routeDigest = digest(`${clientAddress}:${restaurantSlug}:${route}`);
    try {
      const result = await this.redis.eval(
        RATE_LIMIT_SCRIPT,
        4,
        'public-booking:rate:v1:global',
        `public-booking:rate:v1:client:${clientDigest}`,
        `public-booking:rate:v1:slug:${slugDigest}`,
        `public-booking:rate:v1:pair:${routeDigest}`,
        String(GLOBAL_LIMIT),
        String(CLIENT_LIMIT),
        String(SLUG_LIMIT),
        String(ROUTE_LIMITS[route]),
        String(WINDOW_MS),
      );
      if (Number(result) !== 1) {
        throw new HttpException(
          'Too many public booking requests. Please try again shortly.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        'Public booking requests denied because Redis is unavailable',
      );
      throw new ServiceUnavailableException(
        'Public booking is temporarily unavailable',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
