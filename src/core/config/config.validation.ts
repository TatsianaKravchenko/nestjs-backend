import Joi from 'joi';

import { Config } from './config.types';

const MIN_KEY_BYTES = 32;
const DISTINCT_KEYS = [
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'LOGIN_CHALLENGE_HMAC_KEY',
  'AUTH_LOG_PSEUDONYM_KEY',
  'EMAIL_CHANGE_HMAC_KEY',
  'DELETION_CHALLENGE_HMAC_KEY',
] as const;

const strongKey = () =>
  Joi.string()
    .required()
    .custom((value: string, helpers) =>
      Buffer.byteLength(value) >= MIN_KEY_BYTES
        ? value
        : helpers.message({
            custom: `"{#label}" must be at least ${MIN_KEY_BYTES} bytes`,
          }),
    );

export const configValidationSchema = Joi.object<Config>({
  PORT: Joi.number().port().required(),
  NODE_ENV: Joi.string().valid('development', 'production').required(),

  /**
   * Cookie secret
   */
  COOKIE_SECRET: Joi.string().required(),

  /**
   * Health check options
   */
  HEALTH_CHECK_ENABLED: Joi.boolean().optional().default(false),

  /**
   * Throttler options
   */
  THROTTLE_GLOBAL_TTL: Joi.number().optional().default(10000),
  THROTTLE_GLOBAL_LIMIT: Joi.number().optional().default(10),

  /**
   * Registration options
   */
  REGISTRATION_CONFIRMATION_ENABLED: Joi.boolean().optional().default(false),
  REGISTRATION_CONFIRMATION_METHOD: Joi.string()
    .valid('otp', 'magic_link')
    .optional()
    .default('otp'),
  REGISTRATION_SECRET: Joi.string().min(16).required(),
  REGISTRATION_MAGIC_LINK_URL: Joi.string()
    .uri()
    .optional()
    .default('http://localhost:4200/auth/register/confirm'),
  REGISTRATION_THROTTLE_TTL: Joi.number().optional().default(60000),
  REGISTRATION_THROTTLE_LIMIT: Joi.number().optional().default(5),

  /**
   * Authentication options. Every key must be random, at least 32 bytes and
   * distinct from the others; the app refuses to start otherwise.
   */
  JWT_ACCESS_SECRET: strongKey(),
  JWT_REFRESH_SECRET: strongKey(),
  LOGIN_CHALLENGE_HMAC_KEY: strongKey(),
  AUTH_LOG_PSEUDONYM_KEY: strongKey(),
  JWT_ISSUER: Joi.string().required(),
  JWT_AUDIENCE: Joi.string().required(),
  LOGIN_EMAIL_CONFIRMATION_ENABLED: Joi.boolean().optional().default(false),
  LOGIN_EMAIL_CONFIRMATION_METHOD: Joi.string()
    .valid('otp', 'magic_link')
    .optional()
    .default('otp'),
  LOGIN_MAGIC_LINK_URL: Joi.string()
    .uri()
    .optional()
    .default('http://localhost:4200/auth/login/confirm'),
  LOGIN_THROTTLE_TTL: Joi.number().optional().default(60000),
  LOGIN_THROTTLE_LIMIT: Joi.number().optional().default(30),
  LOGIN_FAILURE_WINDOW_MS: Joi.number()
    .optional()
    .default(15 * 60 * 1000),
  LOGIN_FAILURE_LIMIT: Joi.number().optional().default(5),
  REFRESH_THROTTLE_TTL: Joi.number().optional().default(60000),
  REFRESH_THROTTLE_LIMIT: Joi.number().optional().default(30),
  /** Exact origin of a trusted frontend on another origin (e.g. https://app.example.com). */
  AUTH_TRUSTED_ORIGIN: Joi.string().uri().allow('').optional(),
  /** Set when the trusted frontend is cross-site: cookies become SameSite=None; Secure. */
  AUTH_COOKIE_CROSS_SITE: Joi.boolean().optional().default(false),

  /**
   * RBAC options
   */
  RBAC_BOOTSTRAP_ADMIN_USER_ID: Joi.string().uuid().allow('').optional(),

  /**
   * User profile options. `API_PUBLIC_URL` is the externally visible base URL
   * used to build `photoUrl`; it must be HTTPS in production.
   */
  API_PUBLIC_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.string().uri({ scheme: ['https'] }),
    })
    .optional(),
  /** Optional extra Swagger UI servers (root origins, no /api suffix). */
  SWAGGER_DEV_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  SWAGGER_STAGING_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  SWAGGER_PRODUCTION_URL: Joi.string()
    .uri({ scheme: ['https'] })
    .allow('')
    .optional(),
  PROFILE_READ_WINDOW_MS: Joi.number().optional().default(60000),
  PROFILE_READ_OWN_LIMIT: Joi.number().optional().default(120),
  PROFILE_READ_FOREIGN_LIMIT: Joi.number().optional().default(60),
  /** Local filesystem photo storage: single-instance development only. */
  PHOTO_STORAGE_DIR: Joi.string().optional().default('./storage/photos'),
  /** Profile and photo mutations per user and window (30 per hour). */
  PROFILE_MUTATION_WINDOW_MS: Joi.number().optional().default(3600000),
  PROFILE_MUTATION_LIMIT: Joi.number().optional().default(30),

  /**
   * Email change options. The HMAC key is separate from every other key.
   */
  EMAIL_CHANGE_HMAC_KEY: strongKey(),
  EMAIL_CHANGE_METHOD: Joi.string()
    .valid('otp', 'magic_link')
    .optional()
    .default('otp'),
  EMAIL_CHANGE_MAGIC_LINK_URL: Joi.string()
    .uri()
    .optional()
    .default('http://localhost:4200/profile/email-change/confirm'),
  /** At most this many emails per user and window (5 per hour). */
  EMAIL_CHANGE_WINDOW_MS: Joi.number().optional().default(3600000),
  EMAIL_CHANGE_HOURLY_LIMIT: Joi.number().optional().default(5),

  /**
   * Account deletion options. The HMAC key is separate from every other key.
   */
  DELETION_CHALLENGE_HMAC_KEY: strongKey(),
  DELETION_CONFIRMATION_METHOD: Joi.string()
    .valid('otp', 'magic_link')
    .optional()
    .default('otp'),
  DELETION_MAGIC_LINK_URL: Joi.string()
    .uri()
    .optional()
    .default('http://localhost:4200/profile/deletion/confirm'),
  /** At most this many challenge emails per user and window (5 per hour). */
  DELETION_EMAIL_WINDOW_MS: Joi.number().optional().default(3600000),
  DELETION_EMAIL_HOURLY_LIMIT: Joi.number().optional().default(5),
  /** Deletion status reads per IP and window (60 per minute). */
  DELETION_STATUS_WINDOW_MS: Joi.number().optional().default(60000),
  DELETION_STATUS_LIMIT: Joi.number().optional().default(60),
  DELETION_WORKER_ENABLED: Joi.boolean().optional().default(true),
  DELETION_WORKER_INTERVAL_MS: Joi.number().optional().default(5000),
  DELETION_WORKER_LEASE_SECONDS: Joi.number().min(1).optional().default(300),

  /**
   * Admin user list. Cursor keys are `kid:secret` pairs separated by commas
   * (each secret at least 32 bytes); the active id must be one of them. They
   * are optional at startup: a missing or weak setting fails the readiness
   * probe and the endpoint answers 503.
   */
  USER_LIST_CURSOR_ACTIVE_KEY_ID: Joi.string().allow('').optional(),
  USER_LIST_CURSOR_HMAC_KEYS: Joi.string().allow('').optional(),
  /** Limits per window: 60 per actor, 120 per IP. */
  ADMIN_USERS_LIST_WINDOW_MS: Joi.number().optional().default(60000),
  ADMIN_USERS_LIST_ACTOR_LIMIT: Joi.number().optional().default(60),
  ADMIN_USERS_LIST_IP_LIMIT: Joi.number().optional().default(120),

  /**
   * Storage cleanup worker: deletes objects of replaced or cleared photos and
   * sweeps unreferenced objects older than one hour.
   */
  STORAGE_CLEANUP_WORKER_ENABLED: Joi.boolean().optional().default(true),
  STORAGE_CLEANUP_INTERVAL_MS: Joi.number().optional().default(15000),
  STORAGE_ORPHAN_SWEEP_INTERVAL_MS: Joi.number()
    .optional()
    .default(15 * 60 * 1000),

  /**
   * File transformations. The temp directory is private (created with mode
   * 0700, never served); empty means `<os tmp>/mnt-transformations`. The
   * storage directory is the local stand-in for object storage (task 2.4):
   * single-instance development only. Temp job directories older than the
   * sweep age are removed at startup.
   */
  TRANSFORM_TEMP_DIR: Joi.string().allow('').optional(),
  TRANSFORM_STORAGE_DIR: Joi.string()
    .allow('')
    .optional()
    .default('./storage/transformations'),
  TRANSFORM_TEMP_SWEEP_MAX_AGE_MS: Joi.number()
    .min(60000)
    .optional()
    .default(3600000),
  TRANSFORM_TEXT_MAX_INPUT_BYTES: Joi.number()
    .integer()
    .min(1024)
    .max(50 * 1024 * 1024)
    .optional()
    .default(10 * 1024 * 1024),
  TRANSFORM_PNG_MAX_INPUT_BYTES: Joi.number()
    .integer()
    .min(1024)
    .max(50 * 1024 * 1024)
    .optional()
    .default(10 * 1024 * 1024),
  TRANSFORM_JPEG_MAX_INPUT_BYTES: Joi.number()
    .integer()
    .min(1024)
    .max(50 * 1024 * 1024)
    .optional()
    .default(10 * 1024 * 1024),
  TRANSFORM_WORKER_POOL_SIZE: Joi.number().integer().min(1).max(16).optional(),
  TRANSFORM_SHARP_CONCURRENCY: Joi.number()
    .integer()
    .min(1)
    .max(16)
    .optional()
    .default(2),
  /** Conversions that may run at once on this instance; the rest wait (bounded by the timeout). */
  TRANSFORM_MAX_CONCURRENT_CONVERSIONS: Joi.number()
    .integer()
    .min(1)
    .max(64)
    .optional()
    .default(4),
  TRANSFORM_TEXT_TIMEOUT_MS: Joi.number()
    .integer()
    .min(100)
    .max(600000)
    .optional()
    .default(30000),
  TRANSFORM_IMAGE_TIMEOUT_MS: Joi.number()
    .integer()
    .min(100)
    .max(600000)
    .optional()
    .default(30000),
  TRANSFORM_SVG_MAX_INPUT_BYTES: Joi.number()
    .integer()
    .min(1024)
    .max(50 * 1024 * 1024)
    .optional()
    .default(10 * 1024 * 1024),

  /**
   * Transformation history: 60 requests per user per minute on the history
   * endpoints; rows (and their stored files) older than the retention period
   * are removed in batches by a background job.
   */
  TRANSFORM_HISTORY_RATE_LIMIT: Joi.number()
    .integer()
    .min(1)
    .optional()
    .default(60),
  TRANSFORM_HISTORY_RATE_WINDOW_MS: Joi.number()
    .integer()
    .min(1000)
    .optional()
    .default(60000),
  TRANSFORM_HISTORY_RETENTION_DAYS: Joi.number()
    .integer()
    .min(1)
    .optional()
    .default(90),
  TRANSFORM_HISTORY_CLEANUP_ENABLED: Joi.boolean().optional().default(true),
  TRANSFORM_HISTORY_CLEANUP_INTERVAL_MS: Joi.number()
    .integer()
    .min(1000)
    .optional()
    .default(60 * 60 * 1000),
  TRANSFORM_HISTORY_CLEANUP_BATCH_SIZE: Joi.number()
    .integer()
    .min(1)
    .max(1000)
    .optional()
    .default(100),

  /**
   * Saved transformation results (task 2.4). The driver picks the permanent
   * store: `local` (single-instance development, under TRANSFORM_STORAGE_DIR)
   * or `s3` (any S3-compatible service; objects stay private). Staged copies
   * wait in the same store under `pending/` (local: TRANSFORM_STORAGE_DIR/pending)
   * for the upload worker; use `s3` when running more than one instance.
   */
  TRANSFORM_STORAGE_DRIVER: Joi.string()
    .valid('local', 's3')
    .optional()
    .default('local'),
  TRANSFORM_S3_BUCKET: Joi.string().when('TRANSFORM_STORAGE_DRIVER', {
    is: 's3',
    then: Joi.required(),
    otherwise: Joi.allow('').optional(),
  }),
  TRANSFORM_S3_REGION: Joi.string().optional().default('us-east-1'),
  TRANSFORM_S3_ENDPOINT: Joi.string().allow('').optional(),
  TRANSFORM_S3_ACCESS_KEY_ID: Joi.string().allow('').optional(),
  TRANSFORM_S3_SECRET_ACCESS_KEY: Joi.string().allow('').optional(),
  TRANSFORM_S3_FORCE_PATH_STYLE: Joi.boolean().optional().default(false),
  /** How long a stored file stays downloadable after its upload. */
  TRANSFORM_STORED_FILE_RETENTION_DAYS: Joi.number()
    .integer()
    .min(1)
    .optional()
    .default(90),
  TRANSFORM_UPLOAD_WORKER_ENABLED: Joi.boolean().optional().default(true),
  TRANSFORM_UPLOAD_INTERVAL_MS: Joi.number()
    .integer()
    .min(100)
    .optional()
    .default(5000),
  TRANSFORM_UPLOAD_BATCH_SIZE: Joi.number()
    .integer()
    .min(1)
    .max(100)
    .optional()
    .default(10),
  /** A copy still pending after this long becomes `error` (upload_timeout). */
  TRANSFORM_UPLOAD_MAX_AGE_MS: Joi.number()
    .integer()
    .min(1000)
    .optional()
    .default(60 * 60 * 1000),
  /**
   * How long a worker owns a claimed `pending` row. Must exceed the slowest
   * expected upload; after it expires another instance may take the row over.
   */
  TRANSFORM_UPLOAD_LEASE_MS: Joi.number()
    .integer()
    .min(1000)
    .optional()
    .default(60 * 1000),
  TRANSFORM_STORED_FILE_CLEANUP_ENABLED: Joi.boolean().optional().default(true),
  TRANSFORM_STORED_FILE_CLEANUP_INTERVAL_MS: Joi.number()
    .integer()
    .min(1000)
    .optional()
    .default(10 * 60 * 1000),
  TRANSFORM_STORED_FILE_CLEANUP_BATCH_SIZE: Joi.number()
    .integer()
    .min(1)
    .max(1000)
    .optional()
    .default(50),

  /**
   * SMTP options (used to deliver confirmation emails)
   */
  SMTP_HOST: Joi.string().allow('').optional(),
  SMTP_PORT: Joi.number().port().optional().default(587),
  SMTP_USER: Joi.string().allow('').optional(),
  SMTP_PASSWORD: Joi.string().allow('').optional(),
  SMTP_FROM: Joi.string().optional().default('no-reply@localhost'),

  /**
   * PostgreSQL database options
   */
  POSTGRES_HOST: Joi.string().hostname().required(),
  POSTGRES_PORT: Joi.number().port().required(),
  POSTGRES_USER: Joi.string().required(),
  POSTGRES_PASSWORD: Joi.string().required(),
  POSTGRES_DB: Joi.string().required(),
  POSTGRES_SYNCHRONIZE: Joi.boolean().optional().default(false),
  POSTGRES_LOGGING: Joi.boolean().optional().default(false),
  POSTGRES_MIGRATIONS_RUN: Joi.boolean().optional().default(false),
}).custom((config: Record<string, unknown>, helpers) => {
  const values = DISTINCT_KEYS.map((key) => config[key]);
  return new Set(values).size === values.length
    ? config
    : helpers.message({
        custom: `${DISTINCT_KEYS.join(', ')} must all be different`,
      });
});
