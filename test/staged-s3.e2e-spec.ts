import { ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { DataSource } from 'typeorm';
import {
  initializeTransactionalContext,
  StorageDriver,
} from 'typeorm-transactional';

import { AppModule } from '../src/core/app/app.module';
import { ConfigService } from '../src/core/config/config.service';
import { applyGlobalPrefix, setupHttp } from '../src/core/http/http-setup';
import { ProblemDetailsExceptionFilter } from '../src/modules/auth/errors/problem-details-exception.filter';
import { MailService } from '../src/modules/auth/services/mail.service';
import { TokenService } from '../src/modules/auth/services/token.service';
import {
  OBJECT_STORAGE,
  ObjectNotFoundError,
  type ObjectDeleteResult,
  type ObjectStorage,
  type StoredObject,
} from '../src/modules/transformations/services/object-storage';
import { StagingStore } from '../src/modules/transformations/services/staging-store';
import { StoredFileCleaner } from '../src/modules/transformations/services/stored-file-cleaner';
import { StoredFileWorker } from '../src/modules/transformations/services/stored-file.worker';
import { TransformationAuditService } from '../src/modules/transformations/services/transformation-audit.service';
import { ensurePermission, insertGrant } from './support/rbac-sql';

const PREFIX = 'staged-s3-spec';
const RUN = Date.now();

/**
 * The key layout of the S3 adapter in memory: staged copies live under
 * `pending/<key>`, permanent objects under `<key>`. One instance is shared by
 * every "application instance" below, as the bucket would be.
 */
class MemoryBucket implements ObjectStorage {
  readonly objects = new Map<string, Buffer>();

  async save(key: string, sourcePath: string): Promise<void> {
    this.objects.set(key, await readFile(sourcePath));
  }
  async stage(key: string, sourcePath: string): Promise<void> {
    this.objects.set(`pending/${key}`, await readFile(sourcePath));
  }
  promote(key: string): Promise<void> {
    const staged = this.objects.get(`pending/${key}`);
    if (staged) this.objects.set(key, Buffer.from(staged));
    else if (!this.objects.has(key)) throw new ObjectNotFoundError();
    return Promise.resolve();
  }
  read(key: string): Promise<StoredObject> {
    const body = this.objects.get(key);
    if (!body) return Promise.reject(new ObjectNotFoundError());
    return Promise.resolve({
      stream: Readable.from([body]),
      size: body.length,
    });
  }
  delete(key: string): Promise<ObjectDeleteResult> {
    return Promise.resolve(this.objects.delete(key) ? 'deleted' : 'not_found');
  }
  deleteStaged(key: string): Promise<ObjectDeleteResult> {
    return this.delete(`pending/${key}`);
  }
}

describe('Staged results in shared object storage (e2e)', () => {
  let app: NestFastifyApplication;
  let db: DataSource;
  let tempDir: string;
  let storageDir: string;
  let userId: string;
  let worker: StoredFileWorker;
  const bucket = new MemoryBucket();

  const values = (): Record<string, string> => ({
    REGISTRATION_CONFIRMATION_ENABLED: 'false',
    API_PUBLIC_URL: 'https://api.test',
    STORAGE_CLEANUP_WORKER_ENABLED: 'false',
    DELETION_WORKER_ENABLED: 'false',
    TRANSFORM_HISTORY_CLEANUP_ENABLED: 'false',
    TRANSFORM_UPLOAD_WORKER_ENABLED: 'false',
    TRANSFORM_STORED_FILE_CLEANUP_ENABLED: 'false',
    TRANSFORM_HISTORY_RATE_LIMIT: '1000',
    TRANSFORM_TEMP_DIR: tempDir,
    TRANSFORM_STORAGE_DIR: storageDir,
    PHOTO_STORAGE_DIR: join(storageDir, 'photos'),
  });

  const convert = async () => {
    const boundary = `----staged${RUN}`;
    const payload = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="targetFormat"\r\n\r\njson\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="save"\r\n\r\ntrue\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\nContent-Type: text/csv\r\n\r\nname,age\nAnna,1\n\r\n--${boundary}--\r\n`,
    );
    const { access } = await app
      .get(TokenService, { strict: false })
      .issuePair(userId);
    return app.inject({
      method: 'POST',
      url: '/api/convert',
      headers: {
        cookie: `access_token=${access}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload,
    });
  };

  const row = async (id: string) => {
    const rows: {
      storage_status: string;
      stored_file_key: string;
      lease_until: Date | null;
    }[] = await db.query('SELECT * FROM transformations WHERE id = $1', [id]);
    return rows[0];
  };

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'staged-s3-temp-'));
    storageDir = await mkdtemp(join(tmpdir(), 'staged-s3-store-'));
    try {
      initializeTransactionalContext({ storageDriver: StorageDriver.AUTO });
    } catch {
      // Already initialized by another suite in this process.
    }
    const config = { get: (k: string) => values()[k] ?? process.env[k] };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ConfigService)
      .useValue(config)
      .overrideProvider(MailService)
      .useValue({})
      .overrideProvider(OBJECT_STORAGE)
      .useValue(bucket)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ routerOptions: { maxParamLength: 256 } }),
    );
    applyGlobalPrefix(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    app.useGlobalFilters(new ProblemDetailsExceptionFilter());
    await setupHttp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(DataSource);
    worker = app.get(StoredFileWorker);

    await ensurePermission(db, 'transformations', ['convert', 'history']);
    const roles: { id: string }[] = await db.query(
      'INSERT INTO roles (name) VALUES ($1) RETURNING id',
      [`${PREFIX}-${RUN}-role`],
    );
    await insertGrant(db, roles[0].id, 'transformations', [
      'convert',
      'history',
    ]);
    const users: { id: string }[] = await db.query(
      `INSERT INTO users (email, password_hash, status)
       VALUES ($1, 'x-hash', 'active') RETURNING id`,
      [`${PREFIX}-${RUN}@example.test`],
    );
    userId = users[0].id;
    await db.query(
      'INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)',
      [userId, roles[0].id],
    );
    await db.query(
      'UPDATE rbac_policy_state SET version = version + 1 WHERE id = 1',
    );
  });

  afterAll(async () => {
    await db.query(`DELETE FROM users WHERE email LIKE '${PREFIX}-%'`);
    await db.query(
      `DELETE FROM grants WHERE role_id IN
         (SELECT id FROM roles WHERE name LIKE '${PREFIX}-%')`,
    );
    await db.query(`DELETE FROM roles WHERE name LIKE '${PREFIX}-%'`);
    await db.query(
      'UPDATE rbac_policy_state SET version = version + 1 WHERE id = 1',
    );
    await app.close();
    await rm(tempDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  it('save=true stages under pending/ in the shared store, never on local disk', async () => {
    const res = await convert();
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-save-status']).toBe('pending');
    const { stored_file_key: key } = await row(
      res.headers['x-transformation-id'] as string,
    );

    expect(bucket.objects.has(`pending/${key}`)).toBe(true);
    expect(bucket.objects.has(key)).toBe(false);
    expect(existsSync(join(storageDir, 'pending'))).toBe(false);
    expect(existsSync(join(storageDir, 'objects'))).toBe(false);
  });

  it('the worker promotes pending/<key> to <key> and cleans the staged object up', async () => {
    const res = await convert();
    const id = res.headers['x-transformation-id'] as string;
    const { stored_file_key: key } = await row(id);

    await worker.uploadPending();

    expect(await row(id)).toMatchObject({
      storage_status: 'available',
      lease_until: null,
    });
    expect(bucket.objects.has(`pending/${key}`)).toBe(false);
    expect(bucket.objects.get(key)?.toString()).toContain('Anna');
  });

  it('another instance finishes a row whose staged object came from a different instance', async () => {
    const id = (await convert()).headers['x-transformation-id'] as string;
    const { stored_file_key: key } = await row(id);

    // A fresh worker has no local state at all: only the database and the bucket.
    const other = new StoredFileWorker(
      db,
      { get: (k: string) => values()[k] ?? process.env[k] } as never,
      app.get(StagingStore),
      app.get(StoredFileCleaner),
      app.get(TransformationAuditService),
    );
    await other.uploadPending();

    expect((await row(id)).storage_status).toBe('available');
    expect(bucket.objects.has(`pending/${key}`)).toBe(false);
    expect(bucket.objects.has(key)).toBe(true);
  });

  it('a staged object that vanished from the bucket is staging_missing and leaves no object behind', async () => {
    const id = (await convert()).headers['x-transformation-id'] as string;
    const { stored_file_key: key } = await row(id);
    bucket.objects.delete(`pending/${key}`);

    await worker.uploadPending();

    expect(await row(id)).toMatchObject({
      storage_status: 'error',
      lease_until: null,
    });
    expect(bucket.objects.has(key)).toBe(false);
  });
});
