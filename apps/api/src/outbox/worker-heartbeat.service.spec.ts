import { WorkerHeartbeatService } from './worker-heartbeat.service';

describe('WorkerHeartbeatService', () => {
  it('absorbs a rejected Redis heartbeat so the next interval can retry', async () => {
    const service = new WorkerHeartbeatService({ get: jest.fn() } as never);
    const set = jest.fn().mockRejectedValue(new Error('Redis disconnected'));
    (service as unknown as { client: { set: typeof set } }).client = { set };

    await expect(
      (service as unknown as { beat: () => Promise<void> }).beat(),
    ).resolves.toBeUndefined();
    await expect(
      (service as unknown as { beat: () => Promise<void> }).beat(),
    ).resolves.toBeUndefined();
    expect(set).toHaveBeenCalledTimes(2);
  });
});
