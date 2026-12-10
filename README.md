# Backend Template

NestJS backend project template. HTTP kernel is **Fastify** (`@nestjs/platform-fastify`), not Express — use Fastify plugins and types (`NestFastifyApplication`, `app.register(...)`) in `src/main.ts`. Compression (`@fastify/compress`) and cookies (`@fastify/cookie`) are already registered.

## Scripts

```bash
npm run start:dev    # Development with hot reload
npm run start:prod   # Production
npm run build        # Build
npm run lint         # Lint & fix
npm run test         # Unit tests
npm run test:e2e     # E2E tests
```

## Project Structure

```
src/
├── core/
│   ├── config/      # App configuration (env variables)
│   ├── database/    # TypeORM + PostgreSQL connection
│   ├── health/      # Health check endpoints
│   └── app/         # Root module
├── database/        # TypeORM CLI data-source and migrations
├── modules/         # Feature modules
└── main.ts          # Entry point
```

## Database

PostgreSQL and TypeORM are already wired in. Use them for new modules — no extra setup.

- **Local Postgres:** `docker compose up -d` (image and credentials from `.env` / `.env.example`)
- **Connection:** `DatabaseModule` (`src/core/database`) is imported in `AppModule`
- **Entities:** any `*.entity.ts` under `src/` is auto-loaded
- **Repositories:** `TypeOrmModule.forFeature([YourEntity])` in a feature module, then `@InjectRepository(YourEntity)`
- **Transactions:** `@Transactional()` from `typeorm-transactional` (context is initialized in `main.ts`)
- **Schema:** migrations in `src/database/migrations/`. `POSTGRES_SYNCHRONIZE` is `false` by default — do not rely on auto-sync

```bash
npm run migration:generate   # Generate from entity changes
npm run migration:run        # Apply pending migrations
npm run migration:revert     # Roll back the last migration
npm run migration:show       # List applied / pending
```

CLI uses `src/database/data-source.ts`. At runtime, Nest uses the DataSource from `DatabaseModule`. If `POSTGRES_MIGRATIONS_RUN=true`, pending migrations also run on app start.

## Libraries

| Purpose       | Library                  |
|---------------|--------------------------|
| HTTP          | Fastify (`@nestjs/platform-fastify`) |
| Validation    | Joi                      |
| ORM           | TypeORM (`@nestjs/typeorm`) |
| Database      | PostgreSQL (`pg`)        |

## Core Modules

| Purpose       | Module           |
|---------------|-----------------|
| Configuration | `ConfigModule`  |
| Database      | `DatabaseModule` |
| Health Check  | `HealthModule`  |

## File Conversions: Memory Model

The conversion endpoints (`POST /convert`, `POST /images/convert`) bound memory like this:

- **Uploads are streamed to disk.** The multipart file goes straight to a private temp file with the size cap enforced mid-stream (an oversized upload is cut off and its temp file removed); it is never held in memory.
- **CSV to JSON is streamed** (`csv-parse` stream -> JSON writer) record by record with strict UTF-8 checks, so it needs only a few chunks of memory.
- **Instance-wide concurrency limit.** `TRANSFORM_MAX_CONCURRENT_CONVERSIONS` (default 4) bounds the conversions running at once. Waiting requests give up after the conversion timeout or when the client disconnects (504, no permit leaked); the permit is always released.

### Accepted deviation: bounded buffering for tree formats

JSON, YAML, XML (and CSV directions that go through them) and images (PNG, JPEG, SVG) inherently need the whole document as an in-memory tree or pixel buffer, so they are **not** streamed end to end. This is an accepted deviation from pure streaming. Memory is bounded instead by:

1. strict input size caps per format (`TRANSFORM_*_MAX_INPUT_BYTES`) and an output cap (50 MiB);
2. the concurrency semaphore above (worst case is roughly the limit times the per-conversion footprint);
3. worker-thread heap limits (a worker that runs out of memory fails its task, not the process);
4. hard timeouts that terminate the worker.

## Adding a Module

```bash
nest generate module <name>
nest generate controller <name>
nest generate service <name>
```

## Code Style

- Use `@` aliases for imports (e.g., `@config/config.service`)
- Run `npm run format` before committing
- Follow NestJS module pattern
