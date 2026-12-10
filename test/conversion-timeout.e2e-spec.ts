import { ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { mkdtemp, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import {
  initializeTransactionalContext,
  StorageDriver,
} from 'typeorm-transactional';

import { AppModule } from '../src/core/app/app.module';
import { ConfigService } from '../src/core/config/config.service';
import { applyGlobalPrefix, setupHttp } from '../src/core/http/http-setup';
import { SVG_WORKER_POOL } from '../src/modules/image-formats/utils/svg-worker-pool';
import { ProblemDetailsExceptionFilter } from '../src/modules/auth/errors/problem-details-exception.filter';
import { MailService } from '../src/modules/auth/services/mail.service';
import { TokenService } from '../src/modules/auth/services/token.service';
import { TEXT_WORKER_POOL } from '../src/modules/text-formats/utils/text-worker-pool';
import { WorkerPool } from '../src/modules/transformations/services/worker-pool';

const PREFIX = 'conv-timeout-spec';
const SPIN = join(__dirname, 'fixtures', 'spin-worker.js');
const TIMEOUT_MS = 1000;
let counter = 0;
const unique = (label: string) =>
  `${PREFIX}-${label}-${Date.now()}-${counter++}`;

type TestApp = NestFastifyApplication & { db: DataSource };

function multipart(fields: Record<string, string>, file: string, name: string) {
  const boundary = `----convtimeout${Date.now()}${counter++}`;
  const parts = Object.entries(fields).map(
    ([key, value]) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
  );
  parts.push(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n${file}\r\n`,
    `--${boundary}--\r\n`,
  );
  return {
    payload: parts.join(''),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/**
 * The conversion workers are replaced by ones that never return, as if a
 * parser were stuck in a pathological document. The hard timeout must free the
 * request with a 504, terminate the thread and leave the event loop alone.
 */
describe('Conversion timeout (e2e)', () => {
  let app: TestApp;
  let tempDir: string;
  let storageDir: string;
  let convertRole: string;
  let textPool: WorkerPool<unknown, unknown>;
  let svgPool: WorkerPool<unknown, unknown>;

  const env = (): Record<string, string> => ({
    REGISTRATION_CONFIRMATION_ENABLED: 'false',
    API_PUBLIC_URL: 'https://api.test',
    STORAGE_CLEANUP_WORKER_ENABLED: 'false',
    DELETION_WORKER_ENABLED: 'false',
    TRANSFORM_TEMP_DIR: tempDir,
    TRANSFORM_STORAGE_DIR: storageDir,
    PHOTO_STORAGE_DIR: join(storageDir, 'photos'),
    TRANSFORM_TEXT_TIMEOUT_MS: String(TIMEOUT_MS),
    TRANSFORM_IMAGE_TIMEOUT_MS: String(TIMEOUT_MS),
  });

  const bump = () =>
    app.db.query(
      'UPDATE rbac_policy_state SET version = version + 1 WHERE id = 1',
    );

  async function createUser(label: string): Promise<string> {
    const rows: { id: string }[] = await app.db.query(
      `INSERT INTO users (email, password_hash, status)
       VALUES ($1, 'x-hash', 'active') RETURNING id`,
      [`${unique(label)}@example.test`],
    );
    await app.db.query(
      'INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)',
      [rows[0].id, convertRole],
    );
    await bump();
    return rows[0].id;
  }

  async function post(
    userId: string,
    url: string,
    body: ReturnType<typeof multipart>,
  ) {
    const { access } = await app
      .get(TokenService, { strict: false })
      .issuePair(userId);
    return app.inject({
      method: 'POST',
      url,
      headers: {
        cookie: `access_token=${access}`,
        'content-type': body.contentType,
      },
      payload: body.payload,
    });
  }

  /** Polls /health while `work` runs; returns the slowest answer. */
  async function slowestHealth(work: Promise<unknown>) {
    let running = true;
    const latencies: number[] = [];
    const done = work.finally(() => (running = false));
    const poll = (async () => {
      while (running) {
        const started = Date.now();
        const res = await app.inject({ method: 'GET', url: '/health' });
        expect(res.statusCode).toBe(200);
        latencies.push(Date.now() - started);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    })();
    await Promise.all([done, poll]);
    return { count: latencies.length, slowest: Math.max(...latencies) };
  }

  async function expectTempEmpty(): Promise<void> {
    for (let attempt = 0; attempt < 150; attempt++) {
      if ((await readdir(tempDir)).length === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await readdir(tempDir)).toEqual([]);
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'convtimeout-temp-'));
    storageDir = await mkdtemp(join(tmpdir(), 'convtimeout-store-'));
    initializeTransactionalContext({ storageDriver: StorageDriver.AUTO });
    textPool = new WorkerPool({ file: SPIN, size: 1 });
    svgPool = new WorkerPool({ file: SPIN, size: 1 });
    const values = env();
    const config = { get: (key: string) => values[key] ?? process.env[key] };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ConfigService)
      .useValue(config)
      .overrideProvider(MailService)
      .useValue({})
      .overrideProvider(TEXT_WORKER_POOL)
      .useValue(textPool)
      .overrideProvider(SVG_WORKER_POOL)
      .useValue(svgPool)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ routerOptions: { maxParamLength: 256 } }),
    ) as TestApp;
    applyGlobalPrefix(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    app.useGlobalFilters(new ProblemDetailsExceptionFilter());
    await setupHttp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    app.db = app.get(DataSource);

    await app.db.query(
      `INSERT INTO permissions (name, actions)
       VALUES ('transformations', '{convert,history,history_any,download,download_any}')
       ON CONFLICT (name) DO NOTHING`,
    );
    const roles: { id: string }[] = await app.db.query(
      'INSERT INTO roles (name) VALUES ($1) RETURNING id',
      [unique('convert')],
    );
    convertRole = roles[0].id;
    await app.db.query(
      `INSERT INTO role_grants (role_id, permission_id, all_actions, actions)
       SELECT $1, id, false, $2::varchar[] FROM permissions WHERE name = 'transformations'`,
      [convertRole, ['convert']],
    );
    await bump();
  });

  afterAll(async () => {
    await app.db.query(`DELETE FROM users WHERE email LIKE '${PREFIX}-%'`);
    await app.db.query(
      'DELETE FROM role_grants WHERE role_id IN (SELECT id FROM roles WHERE name LIKE $1)',
      [`${PREFIX}-%`],
    );
    await app.db.query(`DELETE FROM roles WHERE name LIKE '${PREFIX}-%'`);
    await bump();
    await app.close();
    await rm(tempDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  const cases = [
    {
      name: 'a text conversion',
      url: '/api/convert',
      // csv -> json is streamed on the main thread; yaml goes through the worker.
      body: () => multipart({ targetFormat: 'yaml' }, 'a,b\n1,2\n', 'a.csv'),
      pool: () => textPool,
    },
    {
      name: 'an svg rasterization',
      url: '/api/images/convert',
      body: () =>
        multipart(
          { targetFormat: 'png' },
          '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>',
          'a.svg',
        ),
      pool: () => svgPool,
    },
  ];

  it.each(cases)(
    '504 for a stalled $name, worker terminated, /health stays responsive',
    async ({ url, body, pool }) => {
      const userId = await createUser('stall');
      const started = Date.now();

      const request = post(userId, url, body());
      const health = await slowestHealth(request);
      const res = await request;

      expect(res.statusCode).toBe(504);
      expect(Date.now() - started).toBeLessThan(TIMEOUT_MS + 3000);
      // The loop kept serving: many probes, none of them held back by the stall.
      expect(health.count).toBeGreaterThan(5);
      expect(health.slowest).toBeLessThan(500);
      expect(pool().stats.workers).toBe(0);

      const rows: { status: string; error_code: string }[] = await app.db.query(
        'SELECT status, error_code FROM transformations WHERE user_id = $1',
        [userId],
      );
      expect(rows).toEqual([{ status: 'error', error_code: 'timeout' }]);
      await expectTempEmpty();
    },
    20_000,
  );
});
