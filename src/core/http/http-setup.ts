import { hasDuplicateKeys } from './duplicate-keys';
import { invalidRequest } from '@/modules/auth/errors/auth.errors';
import multipart from '@fastify/multipart';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';

export { hasDuplicateKeys };

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/**
 * HTTP behavior shared by `main.ts` and the e2e tests: a JSON parser that
 * refuses a repeated key (the default keeps the last one silently) and
 * multipart support with a hard 5 MiB file limit, one file and no text fields.
 */
export async function setupHttp(app: NestFastifyApplication): Promise<void> {
  const adapter = app.getHttpAdapter() as unknown as FastifyAdapter;
  const fastify = adapter.getInstance();
  const { bodyLimit } = fastify.initialConfig;

  adapter.useBodyParser(
    'application/json',
    false,
    { bodyLimit },
    (req, body, done) => {
      const { onProtoPoisoning, onConstructorPoisoning } =
        fastify.initialConfig;
      const parse = fastify.getDefaultJsonParser(
        onProtoPoisoning || 'error',
        onConstructorPoisoning || 'error',
      );
      void parse(req, body as unknown as string, (error, parsed) => {
        if (error) return done(error, undefined);
        if (hasDuplicateKeys(body.toString('utf8'))) {
          return done(invalidRequest('Duplicate key in JSON body'), undefined);
        }
        return done(null, parsed);
      });
    },
  );
  adapter.useBodyParser(
    'application/x-www-form-urlencoded',
    false,
    { bodyLimit },
    (_req, body, done) => {
      done(
        null,
        Object.fromEntries(new URLSearchParams(body.toString('utf8'))),
      );
    },
  );

  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 2 },
  });
}

/** Every route is served under `/api`, except the infrastructure probes. */
export const API_PREFIX = 'api';
export const API_PREFIX_EXCLUDES = ['health', 'health/ready'];

/**
 * Global route prefix shared by `main.ts` and the e2e tests. Must run before
 * the OpenAPI document is built so the documented paths carry the prefix.
 */
export function applyGlobalPrefix(app: NestFastifyApplication): void {
  app.setGlobalPrefix(API_PREFIX, { exclude: API_PREFIX_EXCLUDES });
}
