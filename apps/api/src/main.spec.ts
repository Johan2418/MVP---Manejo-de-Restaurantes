import type { INestApplication } from '@nestjs/common';
import { configureTrustedProxy } from './main';

describe('configureTrustedProxy', () => {
  it('trusts exactly the single Railway proxy hop', () => {
    const set = jest.fn();
    const app = {
      getHttpAdapter: () => ({ getInstance: () => ({ set }) }),
    } as unknown as INestApplication;

    configureTrustedProxy(app);

    expect(set).toHaveBeenCalledWith('trust proxy', 1);
  });
});
