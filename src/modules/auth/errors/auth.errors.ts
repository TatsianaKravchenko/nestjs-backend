import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

export enum ApiErrorCode {
  InvalidCredentials = 'invalid_credentials',
  InvalidSession = 'invalid_session',
  CsrfRejected = 'csrf_rejected',
  RateLimitExceeded = 'rate_limit_exceeded',
  ServiceUnavailable = 'service_unavailable',
  InternalError = 'internal_error',
  InvalidRequest = 'invalid_request',
  Forbidden = 'forbidden',
  NotFound = 'not_found',
  PermissionDenied = 'permission_denied',
  OwnershipDenied = 'ownership_denied',
  AuthorizationUnavailable = 'authorization_unavailable',
  ValidationError = 'validation_error',
  InvalidConfirmation = 'invalid_confirmation',
  ConfirmationUnavailable = 'confirmation_unavailable',
  ConfirmationResendUnavailable = 'confirmation_resend_unavailable',
  EmailAlreadyRegistered = 'email_already_registered',
  LoginResendUnavailable = 'login_resend_unavailable',
  EmailInUse = 'email_in_use',
  UserStateConflict = 'user_state_conflict',
  EmailChangeConflict = 'email_change_conflict',
  LastAccessManager = 'last_access_manager',
  PayloadTooLarge = 'payload_too_large',
  UnsupportedMediaType = 'unsupported_media_type',
  InvalidImage = 'invalid_image',
  EmailChangeUnavailable = 'email_change_unavailable',
  SelfConfirmationRequired = 'self_confirmation_required',
  IdempotencyKeyConflict = 'idempotency_key_conflict',
  DeletionUnavailable = 'deletion_unavailable',
  InvalidCursor = 'invalid_cursor',
  ConversionFailed = 'conversion_failed',
  ConversionTimeout = 'conversion_timeout',
  UnsupportedConversion = 'unsupported_conversion',
  TransformationUnavailable = 'transformation_unavailable',
  FileNotReady = 'file_not_ready',
}

export const TokenFailureReason = {
  Expired: 'expired',
  Claims: 'claims',
  Signature: 'signature',
  Malformed: 'malformed',
  TokenUse: 'token_use',
  Missing: 'missing',
  UserInactive: 'user_inactive',
  TokenVersion: 'token_version',
  UnknownSession: 'unknown_session',
  SessionExpired: 'session_expired',
  ReuseDetected: 'reuse_detected',
} as const;
export type TokenFailureReason =
  (typeof TokenFailureReason)[keyof typeof TokenFailureReason];

export enum JwtErrorName {
  TokenExpired = 'TokenExpiredError',
  NotBefore = 'NotBeforeError',
}

export const JwtErrorMessage = {
  InvalidSignature: 'invalid signature',
  SignatureRequired: 'jwt signature is required',
  IssuerPrefix: 'jwt issuer',
  AudiencePrefix: 'jwt audience',
} as const;

const response = (
  statusCode: number,
  code: ApiErrorCode,
  message: string,
  extensions: Record<string, unknown> = {},
) => ({ statusCode, code, message, ...extensions });

export const invalidCredentials = (): UnauthorizedException =>
  new UnauthorizedException(
    response(
      HttpStatus.UNAUTHORIZED,
      ApiErrorCode.InvalidCredentials,
      'Invalid credentials',
    ),
  );

export const invalidSession = (): UnauthorizedException =>
  new UnauthorizedException(
    response(
      HttpStatus.UNAUTHORIZED,
      ApiErrorCode.InvalidSession,
      'Invalid session',
    ),
  );

export const csrfRejected = (): ForbiddenException =>
  new ForbiddenException(
    response(
      HttpStatus.FORBIDDEN,
      ApiErrorCode.CsrfRejected,
      'Request rejected',
    ),
  );

export const permissionDenied = (): ForbiddenException =>
  new ForbiddenException(
    response(
      HttpStatus.FORBIDDEN,
      ApiErrorCode.PermissionDenied,
      'Access denied',
    ),
  );

export const ownershipDenied = (): ForbiddenException =>
  new ForbiddenException(
    response(
      HttpStatus.FORBIDDEN,
      ApiErrorCode.OwnershipDenied,
      'Access denied',
    ),
  );

/** The user store, policy snapshot or route configuration cannot be trusted: fail closed. */
export const authorizationUnavailable = (): ServiceUnavailableException =>
  new ServiceUnavailableException(
    response(
      HttpStatus.SERVICE_UNAVAILABLE,
      ApiErrorCode.AuthorizationUnavailable,
      'Authorization is temporarily unavailable',
    ),
  );

export const rateLimitExceeded = (): HttpException =>
  new HttpException(
    response(
      HttpStatus.TOO_MANY_REQUESTS,
      ApiErrorCode.RateLimitExceeded,
      'Too many failed attempts',
    ),
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const notFound = (message = 'Not found'): NotFoundException =>
  new NotFoundException(
    response(HttpStatus.NOT_FOUND, ApiErrorCode.NotFound, message),
  );

export const requestRateLimited = (retryAfterSeconds: number): HttpException =>
  new HttpException(
    response(
      HttpStatus.TOO_MANY_REQUESTS,
      ApiErrorCode.RateLimitExceeded,
      'Too many requests',
      { retryAfterSeconds },
    ),
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const serviceUnavailable = (
  message = 'Service unavailable',
  extensions: Record<string, unknown> = {},
): ServiceUnavailableException =>
  new ServiceUnavailableException(
    response(
      HttpStatus.SERVICE_UNAVAILABLE,
      ApiErrorCode.ServiceUnavailable,
      message,
      extensions,
    ),
  );

export const invalidRequest = (
  message: string,
  code: ApiErrorCode = ApiErrorCode.InvalidRequest,
): BadRequestException =>
  new BadRequestException(response(HttpStatus.BAD_REQUEST, code, message));

/** Tampered, expired, foreign-key or wrong-query cursor: one answer for all. */
export const invalidCursor = (): BadRequestException =>
  invalidRequest('Invalid cursor', ApiErrorCode.InvalidCursor);

export const invalidConfirmation = (): BadRequestException =>
  invalidRequest(
    'Invalid or expired confirmation',
    ApiErrorCode.InvalidConfirmation,
  );

export const loginDeliveryUnavailable = (
  method: string,
  attemptId: string,
  retryAfterSeconds: number,
): ServiceUnavailableException =>
  serviceUnavailable(
    'Could not send the email. Resend or log in again after the pause.',
    {
      code: ApiErrorCode.ConfirmationUnavailable,
      confirmationRequired: true,
      method,
      attemptId,
      retryAfterSeconds,
    },
  );

export const loginResendDeliveryUnavailable = (): ServiceUnavailableException =>
  serviceUnavailable('Could not send the email. Try again after the pause.', {
    code: ApiErrorCode.ConfirmationUnavailable,
  });

export const registrationDeliveryUnavailable =
  (): ServiceUnavailableException =>
    serviceUnavailable(
      'Could not send the confirmation email. Use resend to try again.',
      { code: ApiErrorCode.ConfirmationUnavailable },
    );

export const confirmationResendUnavailable = (): BadRequestException =>
  invalidRequest(
    'Registration cannot be resent',
    ApiErrorCode.ConfirmationResendUnavailable,
  );

export const loginResendUnavailable = (): BadRequestException =>
  invalidRequest('Login cannot be resent', ApiErrorCode.LoginResendUnavailable);

export const emailAlreadyRegistered = (): ConflictException =>
  new ConflictException(
    response(
      HttpStatus.CONFLICT,
      ApiErrorCode.EmailAlreadyRegistered,
      'Email is already registered',
    ),
  );

export const loginResendTooSoon = (retryAfterSeconds: number): HttpException =>
  new HttpException(
    response(
      HttpStatus.TOO_MANY_REQUESTS,
      ApiErrorCode.RateLimitExceeded,
      'A new email can be requested after the pause',
      { retryAfterSeconds },
    ),
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const registrationResendTooSoon = (
  retryAfterSeconds: number,
): HttpException =>
  new HttpException(
    response(
      HttpStatus.TOO_MANY_REQUESTS,
      ApiErrorCode.RateLimitExceeded,
      `Resend is allowed once per ${retryAfterSeconds} seconds`,
      { retryAfterSeconds },
    ),
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const registrationAttemptsExhausted = (): HttpException =>
  new HttpException(
    response(
      HttpStatus.TOO_MANY_REQUESTS,
      ApiErrorCode.RateLimitExceeded,
      'Too many failed attempts. Request a new code.',
    ),
    HttpStatus.TOO_MANY_REQUESTS,
  );

/** 409 with a stable machine-readable code. */
export const conflict = (
  code: ApiErrorCode,
  message: string,
): ConflictException =>
  new ConflictException(response(HttpStatus.CONFLICT, code, message));

export const emailInUse = (): ConflictException =>
  conflict(ApiErrorCode.EmailInUse, 'Email is already in use');

/** The target is pending, deleting or deleted: edits do not apply. */
export const userStateConflict = (): ConflictException =>
  conflict(ApiErrorCode.UserStateConflict, 'The user cannot be changed');

export const lastAccessManager = (): ConflictException =>
  conflict(
    ApiErrorCode.LastAccessManager,
    'At least one active user with rbac@manage must remain',
  );

/** The saved file is still being stored; try again shortly. */
export const fileNotReady = (): ConflictException =>
  conflict(ApiErrorCode.FileNotReady, 'The file is not ready yet');

export const payloadTooLarge = (message: string): PayloadTooLargeException =>
  new PayloadTooLargeException(
    response(
      HttpStatus.PAYLOAD_TOO_LARGE,
      ApiErrorCode.PayloadTooLarge,
      message,
    ),
  );

export const unsupportedMediaType = (
  message: string,
): UnsupportedMediaTypeException =>
  new UnsupportedMediaTypeException(
    response(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      ApiErrorCode.UnsupportedMediaType,
      message,
    ),
  );

/** The conversion library did not finish in time. The body never names the library. */
export const gatewayTimeout = (message: string): GatewayTimeoutException =>
  new GatewayTimeoutException(
    response(
      HttpStatus.GATEWAY_TIMEOUT,
      ApiErrorCode.ConversionTimeout,
      message,
    ),
  );

export const invalidImage = (message: string): BadRequestException =>
  invalidRequest(message, ApiErrorCode.InvalidImage);

/**
 * The challenge is committed but SMTP did not take the email. The body tells
 * the client how to continue (resend after the pause); it never has a secret.
 */
export const emailChangeDeliveryUnavailable = (
  method: string,
  challengeId: string,
  retryAfterSeconds: number,
): ServiceUnavailableException =>
  serviceUnavailable('Could not send the email. Use resend after the pause.', {
    code: ApiErrorCode.EmailChangeUnavailable,
    confirmationRequired: true,
    method,
    challengeId,
    retryAfterSeconds,
  });

/** An administrator may not delete the own account: it needs the email challenge. */
export const selfConfirmationRequired = (): ForbiddenException =>
  new ForbiddenException(
    response(
      HttpStatus.FORBIDDEN,
      ApiErrorCode.SelfConfirmationRequired,
      'Delete the own account with the confirmation flow',
    ),
  );

/** The same `Idempotency-Key` was used for another user. */
export const idempotencyKeyConflict = (): ConflictException =>
  conflict(
    ApiErrorCode.IdempotencyKeyConflict,
    'The Idempotency-Key belongs to another request',
  );

/** The challenge is committed but SMTP did not take the email (no secret in the body). */
export const deletionDeliveryUnavailable = (
  method: string,
  challengeId: string,
  retryAfterSeconds: number,
): ServiceUnavailableException =>
  serviceUnavailable('Could not send the email. Use resend after the pause.', {
    code: ApiErrorCode.DeletionUnavailable,
    confirmationRequired: true,
    method,
    challengeId,
    retryAfterSeconds,
  });

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code: string;
  [extension: string]: unknown;
}

export const PROBLEM_DETAILS_SCHEMA = {
  type: 'object',
  required: ['type', 'title', 'status', 'detail', 'instance', 'code'],
  properties: {
    type: { type: 'string', format: 'uri-reference' },
    title: { type: 'string' },
    status: { type: 'integer' },
    detail: { type: 'string' },
    instance: { type: 'string' },
    code: { type: 'string' },
  },
  additionalProperties: true,
};
