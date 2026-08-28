import { ConfigService } from '@nestjs/config';
import { CalendarSyncProcessor } from './calendar-sync.processor';

describe('CalendarSyncProcessor feature gate', () => {
  it('does not select or sync Google integrations while disabled', async () => {
    const findMany = jest.fn();
    const syncRestaurant = jest.fn();
    const processor = new CalendarSyncProcessor(
      { integration: { findMany } } as never,
      { syncRestaurant } as never,
      new ConfigService({ GOOGLE_CALENDAR_ENABLED: false }),
    );

    await processor.process({ name: 'sync-all', data: {} } as never);
    await processor.process({
      name: 'sync-restaurant',
      data: { restaurantId: 'r-1' },
    } as never);

    expect(findMany).not.toHaveBeenCalled();
    expect(syncRestaurant).not.toHaveBeenCalled();
  });

  it('selects and syncs Google integrations while enabled', async () => {
    const findMany = jest.fn().mockResolvedValue([{ restaurantId: 'r-1' }]);
    const syncRestaurant = jest.fn().mockResolvedValue({
      pushed: 0,
      pulled: 0,
      deleted: 0,
    });
    const processor = new CalendarSyncProcessor(
      { integration: { findMany } } as never,
      { syncRestaurant } as never,
      new ConfigService({ GOOGLE_CALENDAR_ENABLED: true }),
    );

    await processor.process({ name: 'sync-all', data: {} } as never);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(syncRestaurant).toHaveBeenCalledWith('r-1');
  });
});
