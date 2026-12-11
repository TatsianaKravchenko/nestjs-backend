import { Injectable, Logger } from '@nestjs/common';
import { createReadStream } from 'fs';
import { copyFile, mkdir, rename, stat, unlink } from 'fs/promises';
import { join, resolve } from 'path';

import { ConfigService } from '@/core/config/config.service';

import {
  ObjectNotFoundError,
  type ObjectDeleteResult,
  type ObjectStorage,
  StoragePermanentError,
  StorageUnavailableError,
  STORAGE_KEY_PATTERN,
  type StoredObject,
} from './object-storage';

/**
 * Local-disk `ObjectStorage` under `<TRANSFORM_STORAGE_DIR>/objects`, with the
 * staging area in `<TRANSFORM_STORAGE_DIR>/pending`. For single-instance
 * development (use the S3 driver with several instances). A key that is not an
 * opaque token never touches the disk, so a key cannot leave the base
 * directory. A write goes to a temporary name first and is renamed, so a reader
 * never sees half a file.
 */
@Injectable()
export class LocalObjectStorage implements ObjectStorage {
  private readonly logger = new Logger(LocalObjectStorage.name);

  constructor(private readonly config: ConfigService) {}

  private base(): string {
    return resolve(
      this.config.get('TRANSFORM_STORAGE_DIR') || './storage/transformations',
    );
  }

  private dir(): string {
    return join(this.base(), 'objects');
  }

  private stagingDir(): string {
    return join(this.base(), 'pending');
  }

  async save(key: string, sourcePath: string): Promise<void> {
    if (!STORAGE_KEY_PATTERN.test(key)) throw new StoragePermanentError('key');
    const target = join(this.dir(), key);
    const partial = `${target}.part`;
    try {
      await mkdir(this.dir(), { recursive: true });
      await copyFile(sourcePath, partial);
      await rename(partial, target);
    } catch (error) {
      await unlink(partial).catch(() => undefined);
      this.fail('save', error);
      throw new StorageUnavailableError();
    }
  }

  async stage(key: string, sourcePath: string): Promise<void> {
    if (!STORAGE_KEY_PATTERN.test(key)) throw new StoragePermanentError('key');
    const target = join(this.stagingDir(), key);
    const partial = `${target}.part`;
    try {
      await mkdir(this.stagingDir(), { recursive: true });
      await copyFile(sourcePath, partial);
      await rename(partial, target);
    } catch (error) {
      await unlink(partial).catch(() => undefined);
      this.fail('stage', error);
      throw new StorageUnavailableError();
    }
  }

  async promote(key: string): Promise<void> {
    if (!STORAGE_KEY_PATTERN.test(key)) throw new StoragePermanentError('key');
    const target = join(this.dir(), key);
    const partial = `${target}.part`;
    try {
      await mkdir(this.dir(), { recursive: true });
      await copyFile(join(this.stagingDir(), key), partial);
      await rename(partial, target);
    } catch (error) {
      await unlink(partial).catch(() => undefined);
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        // The staged copy is gone: fine when an earlier attempt already promoted it.
        const done = await stat(target).then(
          (s) => s.isFile(),
          () => false,
        );
        if (done) return;
        throw new ObjectNotFoundError();
      }
      this.fail('promote', error);
      throw new StorageUnavailableError();
    }
  }

  async read(key: string): Promise<StoredObject> {
    if (!STORAGE_KEY_PATTERN.test(key)) throw new ObjectNotFoundError();
    const path = join(this.dir(), key);
    try {
      const { size } = await stat(path);
      return { stream: createReadStream(path), size };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        throw new ObjectNotFoundError();
      }
      this.fail('read', error);
      throw new StorageUnavailableError();
    }
  }

  async delete(key: string): Promise<ObjectDeleteResult> {
    if (!STORAGE_KEY_PATTERN.test(key)) return 'not_found';
    return this.unlinkResult(join(this.dir(), key), 'delete');
  }

  async deleteStaged(key: string): Promise<ObjectDeleteResult> {
    if (!STORAGE_KEY_PATTERN.test(key)) return 'not_found';
    return this.unlinkResult(join(this.stagingDir(), key), 'delete_staged');
  }

  private async unlinkResult(
    path: string,
    operation: string,
  ): Promise<ObjectDeleteResult> {
    try {
      await unlink(path);
      return 'deleted';
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'not_found';
      this.fail(operation, error);
      return 'unavailable';
    }
  }

  /** Only the errno is logged: never the path or the key. */
  private fail(operation: string, error: unknown): void {
    this.logger.error({
      event: 'transformation.storage_failed',
      category: 'storage',
      operation,
      errorCode: (error as NodeJS.ErrnoException).code ?? 'unknown',
    });
  }
}
