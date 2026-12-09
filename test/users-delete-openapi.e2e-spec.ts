import { applyGlobalPrefix } from '@/core/http/http-setup';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import {
  initializeTransactionalContext,
  StorageDriver,
} from 'typeorm-transactional';

import { buildSwaggerServers } from '../src/core/http/swagger-servers';
import { AppModule } from '../src/core/app/app.module';

interface Operation {
  responses: Record<string, unknown>;
  parameters?: { name: string; in: string }[];
  requestBody?: unknown;
}

describe('Account deletion OpenAPI document (e2e)', () => {
  let app: NestFastifyApplication;
  let paths: Record<string, Record<string, Operation>>;
  let schemas: Record<string, unknown>;
  let servers: { url: string; description?: string }[];

  beforeAll(async () => {
    initializeTransactionalContext({ storageDriver: StorageDriver.AUTO });
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    applyGlobalPrefix(app);
    await app.init();
    const builder = new DocumentBuilder().setTitle('test');
    for (const { url, description } of buildSwaggerServers({
      port: 3007,
      apiPublicUrl: 'https://api.example.com/api',
    })) {
      builder.addServer(url, description);
    }
    const document = SwaggerModule.createDocument(app, builder.build());
    servers = document.servers ?? [];
    paths = document.paths as typeof paths;
    schemas = (document.components?.schemas ?? {}) as typeof schemas;
  });

  afterAll(async () => {
    await app.close();
  });

  const USER = '/api/users/{userId}';

  it('lists root-origin servers, so paths keep their /api prefix once', () => {
    expect(servers.map((s) => s.url)).toEqual([
      'http://localhost:3007',
      'https://api.example.com',
    ]);
    // Only the health probes are served outside the prefix.
    const unprefixed = Object.keys(paths).filter(
      (p) => !p.startsWith('/api/') && !p.startsWith('/health'),
    );
    expect(unprefixed).toEqual([]);
  });

  it.each([
    ['post', `${USER}/deletion-challenge`, ['202', '401', '403', '429', '503']],
    [
      'post',
      `${USER}/deletion-challenge/resend`,
      ['202', '400', '401', '403', '429'],
    ],
    [
      'post',
      `${USER}/deletion-confirm`,
      ['202', '400', '401', '403', '409', '429'],
    ],
    ['delete', USER, ['202', '401', '403', '404', '409']],
    ['get', `${USER}/deletion-status`, ['200', '403', '404', '429']],
  ])('documents %s %s with its responses', (method, path, codes) => {
    const operation = paths[path]?.[method];
    expect(operation).toBeDefined();
    for (const code of codes) {
      expect(operation.responses).toHaveProperty(code);
    }
  });

  it('documents the Idempotency-Key and Deletion-Receipt headers', () => {
    const confirm = paths[`${USER}/deletion-confirm`].post;
    expect(confirm.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header' }),
    );
    const status = paths[`${USER}/deletion-status`].get;
    expect(status.parameters).toContainEqual(
      expect.objectContaining({ name: 'Deletion-Receipt', in: 'header' }),
    );
  });

  it('documents the 403/409/429 outcomes of DELETE', () => {
    const remove = paths[USER].delete;
    for (const code of ['401', '403', '409', '429']) {
      expect(remove.responses).toHaveProperty(code);
    }
  });

  it('registers the response schemas', () => {
    for (const name of [
      'DeletionAcceptedDto',
      'DeletionStatusDto',
      'DeletionChallengeAcceptedDto',
      'ConfirmDeletionDto',
      'ResendDeletionDto',
    ]) {
      expect(schemas).toHaveProperty(name);
    }
  });
});
