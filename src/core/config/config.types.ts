export interface Config {
  PORT: number;
  NODE_ENV: 'development' | 'production';

  /**
   * Cookie secret
   */
  COOKIE_SECRET: string;

  /**
   * Health check options
   */
  HEALTH_CHECK_ENABLED?: boolean;

  /**
   * Throttler options
   */
  THROTTLE_GLOBAL_TTL?: number;
  THROTTLE_GLOBAL_LIMIT?: number;

  /**
   * Registration options
   */
  REGISTRATION_CONFIRMATION_ENABLED?: boolean;
  REGISTRATION_CONFIRMATION_METHOD?: 'otp' | 'magic_link';
  REGISTRATION_SECRET: string;
  REGISTRATION_MAGIC_LINK_URL?: string;
  REGISTRATION_THROTTLE_TTL?: number;
  REGISTRATION_THROTTLE_LIMIT?: number;

  /**
   * Authentication options
   */
  JWT_ACCESS_SECRET: string;
  JWT_REFRESH_SECRET: string;
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
  LOGIN_CHALLENGE_HMAC_KEY: string;
  AUTH_LOG_PSEUDONYM_KEY: string;
  LOGIN_EMAIL_CONFIRMATION_ENABLED?: boolean;
  LOGIN_EMAIL_CONFIRMATION_METHOD?: 'otp' | 'magic_link';
  LOGIN_MAGIC_LINK_URL?: string;
  LOGIN_THROTTLE_TTL?: number;
  LOGIN_THROTTLE_LIMIT?: number;
  LOGIN_FAILURE_WINDOW_MS?: number;
  LOGIN_FAILURE_LIMIT?: number;
  REFRESH_THROTTLE_TTL?: number;
  REFRESH_THROTTLE_LIMIT?: number;
  AUTH_TRUSTED_ORIGIN?: string;
  AUTH_COOKIE_CROSS_SITE?: boolean;

  /**
   * RBAC options
   */
  RBAC_BOOTSTRAP_ADMIN_USER_ID?: string;

  /**
   * User profile options
   */
  API_PUBLIC_URL?: string;
  SWAGGER_DEV_URL?: string;
  SWAGGER_STAGING_URL?: string;
  SWAGGER_PRODUCTION_URL?: string;
  PROFILE_READ_WINDOW_MS?: number;
  PROFILE_READ_OWN_LIMIT?: number;
  PROFILE_READ_FOREIGN_LIMIT?: number;
  PHOTO_STORAGE_DIR?: string;
  PROFILE_MUTATION_WINDOW_MS?: number;
  PROFILE_MUTATION_LIMIT?: number;

  /**
   * Email change options
   */
  EMAIL_CHANGE_HMAC_KEY: string;
  EMAIL_CHANGE_METHOD?: 'otp' | 'magic_link';
  EMAIL_CHANGE_MAGIC_LINK_URL?: string;
  EMAIL_CHANGE_WINDOW_MS?: number;
  EMAIL_CHANGE_HOURLY_LIMIT?: number;

  /**
   * Account deletion options
   */
  DELETION_CHALLENGE_HMAC_KEY: string;
  DELETION_CONFIRMATION_METHOD?: 'otp' | 'magic_link';
  DELETION_MAGIC_LINK_URL?: string;
  DELETION_EMAIL_WINDOW_MS?: number;
  DELETION_EMAIL_HOURLY_LIMIT?: number;
  DELETION_STATUS_WINDOW_MS?: number;
  DELETION_STATUS_LIMIT?: number;
  DELETION_WORKER_ENABLED?: boolean;
  DELETION_WORKER_INTERVAL_MS?: number;
  DELETION_WORKER_LEASE_SECONDS?: number;

  /**
   * Admin user list options
   */
  USER_LIST_CURSOR_ACTIVE_KEY_ID?: string;
  USER_LIST_CURSOR_HMAC_KEYS?: string;
  ADMIN_USERS_LIST_WINDOW_MS?: number;
  ADMIN_USERS_LIST_ACTOR_LIMIT?: number;
  ADMIN_USERS_LIST_IP_LIMIT?: number;

  /**
   * Storage cleanup worker options
   */
  STORAGE_CLEANUP_WORKER_ENABLED?: boolean;
  STORAGE_CLEANUP_INTERVAL_MS?: number;
  STORAGE_ORPHAN_SWEEP_INTERVAL_MS?: number;

  /**
   * File transformation options
   */
  TRANSFORM_TEMP_DIR?: string;
  TRANSFORM_STORAGE_DIR?: string;
  TRANSFORM_TEMP_SWEEP_MAX_AGE_MS?: number;
  /** Input limit of the text-format conversions (CSV, JSON, XML, YAML). */
  TRANSFORM_TEXT_MAX_INPUT_BYTES?: number;
  /** Input limit of PNG files. */
  TRANSFORM_PNG_MAX_INPUT_BYTES?: number;
  /** Input limit of JPEG files. */
  TRANSFORM_JPEG_MAX_INPUT_BYTES?: number;
  /** Input limit of SVG files. */
  TRANSFORM_SVG_MAX_INPUT_BYTES?: number;
  /** Worker threads per conversion pool (text, SVG); default: CPUs - 1, 1 to 4. */
  TRANSFORM_WORKER_POOL_SIZE?: number;
  /** libvips threads used by sharp (process-wide). */
  TRANSFORM_SHARP_CONCURRENCY?: number;
  TRANSFORM_MAX_CONCURRENT_CONVERSIONS?: number;
  /** Hard time limit of one text / image conversion, in milliseconds. */
  TRANSFORM_TEXT_TIMEOUT_MS?: number;
  TRANSFORM_IMAGE_TIMEOUT_MS?: number;
  /** History endpoints: requests per user in each window. */
  TRANSFORM_HISTORY_RATE_LIMIT?: number;
  TRANSFORM_HISTORY_RATE_WINDOW_MS?: number;
  /** History retention: rows older than this many days are deleted. */
  TRANSFORM_HISTORY_RETENTION_DAYS?: number;
  TRANSFORM_HISTORY_CLEANUP_ENABLED?: boolean;
  TRANSFORM_HISTORY_CLEANUP_INTERVAL_MS?: number;
  TRANSFORM_HISTORY_CLEANUP_BATCH_SIZE?: number;
  /** Permanent store of saved results: `local` (development) or `s3`. */
  TRANSFORM_STORAGE_DRIVER?: 'local' | 's3';
  TRANSFORM_S3_BUCKET?: string;
  TRANSFORM_S3_REGION?: string;
  TRANSFORM_S3_ENDPOINT?: string;
  TRANSFORM_S3_ACCESS_KEY_ID?: string;
  TRANSFORM_S3_SECRET_ACCESS_KEY?: string;
  TRANSFORM_S3_FORCE_PATH_STYLE?: boolean;
  /** Days a stored file stays downloadable after its upload. */
  TRANSFORM_STORED_FILE_RETENTION_DAYS?: number;
  TRANSFORM_UPLOAD_WORKER_ENABLED?: boolean;
  TRANSFORM_UPLOAD_INTERVAL_MS?: number;
  TRANSFORM_UPLOAD_BATCH_SIZE?: number;
  /** A copy still pending after this long becomes `error`. */
  TRANSFORM_UPLOAD_MAX_AGE_MS?: number;
  /** How long a worker owns a claimed `pending` row before another may take it. */
  TRANSFORM_UPLOAD_LEASE_MS?: number;
  TRANSFORM_STORED_FILE_CLEANUP_ENABLED?: boolean;
  TRANSFORM_STORED_FILE_CLEANUP_INTERVAL_MS?: number;
  TRANSFORM_STORED_FILE_CLEANUP_BATCH_SIZE?: number;

  /**
   * SMTP options (used to deliver confirmation emails)
   */
  SMTP_HOST?: string;
  SMTP_PORT?: number;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  SMTP_FROM?: string;

  /**
   * PostgreSQL database options
   */
  POSTGRES_HOST: string;
  POSTGRES_PORT: number;
  POSTGRES_USER: string;
  POSTGRES_PASSWORD: string;
  POSTGRES_DB: string;
  POSTGRES_SYNCHRONIZE?: boolean;
  POSTGRES_LOGGING?: boolean;
  POSTGRES_MIGRATIONS_RUN?: boolean;
}
