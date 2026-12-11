import { Inject, Injectable, Logger } from '@nestjs/common';

import { OBJECT_STORAGE, type ObjectStorage } from './object-storage';

/**
 * Internal staging area for `save=true` results: a copy waits under its random
 * key until the upload worker has moved it to its permanent key. It lives in
 * the shared object store (`pending/<key>` in S3), not on the local disk, so any
 * application instance can promote or remove it. It is never served. A key that
 * is not an opaque token never reaches the store.
 */
@Injectable()
export class StagingStore {
  private readonly logger = new Logger(StagingStore.name);

  constructor(
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  /** Uploads a finished file under `key`. Throws when it fails. */
  async stage(key: string, sourcePath: string): Promise<void> {
    await this.storage.stage(key, sourcePath);
  }

  /**
   * Copies the staged object to its permanent key (idempotent). Throws
   * `ObjectNotFoundError` when it is neither staged nor already promoted, and
   * the storage errors of `ObjectStorage.promote`.
   */
  async promote(key: string): Promise<void> {
    await this.storage.promote(key);
  }

  /** Removes a staged copy. A missing one is fine; returns false on a real failure. */
  async remove(key: string): Promise<boolean> {
    const result = await this.storage.deleteStaged(key);
    if (result === 'unavailable') {
      this.logger.error({
        event: 'transformation.staging_cleanup_failed',
        category: 'storage',
        errorCode: 'storage_unavailable',
      });
      return false;
    }
    return true;
  }
}
