import { BadRequestException } from '@nestjs/common';
import { UserRole } from '../prisma/prisma-types';
import { AnalyticsController } from './analytics.controller';

describe('AnalyticsController', () => {
  const principal = {
    userId: 'user-a',
    tenantId: 'tenant-a',
    role: UserRole.ADMIN,
  };
  const overview = jest.fn();
  const controller = new AnalyticsController({ overview } as never);

  beforeEach(() => overview.mockReset());

  it.each(['abc', '1.5'])('rejects days=%s', (days) => {
    expect(() => controller.overview(principal, 'restaurant-a', days)).toThrow(
      BadRequestException,
    );
    expect(overview).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, 14],
    ['30', 30],
  ])('reads days=%s as %d', (days, expected) => {
    void controller.overview(principal, 'restaurant-a', days);
    expect(overview).toHaveBeenCalledWith('tenant-a', 'restaurant-a', expected);
  });
});
