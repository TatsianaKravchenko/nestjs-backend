import { Logger } from '@nestjs/common';

import { ObjectNotFoundError } from './object-storage';
import { StagingStore } from './staging-store';

const KEY = 'AbCdEfGh01234567-_xyz';

describe('StagingStore', () => {
  const storage = {
    stage: jest.fn(),
    promote: jest.fn(),
    deleteStaged: jest.fn(),
  };
  let store: StagingStore;
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    jest.resetAllMocks();
    store = new StagingStore(storage as never);
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  it('stages in the shared object store, not on the local disk', async () => {
    storage.stage.mockResolvedValue(undefined);
    await store.stage(KEY, '/tmp/out.bin');
    expect(storage.stage).toHaveBeenCalledWith(KEY, '/tmp/out.bin');
  });

  it('lets a stage failure through', async () => {
    storage.stage.mockRejectedValue(new Error('boom'));
    await expect(store.stage(KEY, '/tmp/out.bin')).rejects.toThrow('boom');
  });

  it('promotes through the store and passes its errors on', async () => {
    storage.promote.mockResolvedValueOnce(undefined);
    await store.promote(KEY);
    expect(storage.promote).toHaveBeenCalledWith(KEY);
    storage.promote.mockRejectedValueOnce(new ObjectNotFoundError());
    await expect(store.promote(KEY)).rejects.toBeInstanceOf(
      ObjectNotFoundError,
    );
  });

  it.each(['deleted', 'not_found'] as const)(
    'remove counts %s as removed',
    async (result) => {
      storage.deleteStaged.mockResolvedValue(result);
      await expect(store.remove(KEY)).resolves.toBe(true);
      expect(errorLog).not.toHaveBeenCalled();
    },
  );

  it('reports a real failure without logging the key', async () => {
    storage.deleteStaged.mockResolvedValue('unavailable');
    await expect(store.remove(KEY)).resolves.toBe(false);
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain('transformation.staging_cleanup_failed');
    expect(logged).not.toContain(KEY);
  });
});
