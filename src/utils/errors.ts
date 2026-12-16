import { ZodError } from 'zod';

/** Extra facts a client may act on. Unlike `details`, these are always sent in the response. */
export interface ErrorMeta {
  /** How many more times a one-time code may be tried. */
  attemptsRemaining?: number;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isOperational: boolean;
  public readonly details?: unknown;
  public meta?: ErrorMeta;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    details?: unknown,
    isOperational = true,
  ) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = isOperational;
    this.details = details;

    Object.setPrototypeOf(this, new.target.prototype);
    Error.captureStackTrace(this, this.constructor);
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad Request', details?: unknown, code = 'BAD_REQUEST') {
    super(message, 400, code, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action') {
    super(message, 403, 'FORBIDDEN');
  }
}

/** A 403 from the authorization pipeline, carrying the spec's code (Authentication spec 11). */
export class AccessDeniedError extends AppError {
  constructor(code: string, message = 'You do not have permission to perform this action') {
    super(message, 403, code);
  }
}

export class NotFoundError extends AppError {
  constructor(resource = 'Resource', options: { message?: string; code?: string } = {}) {
    super(options.message ?? `${resource} not found`, 404, options.code ?? 'NOT_FOUND');
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource already exists') {
    super(message, 409, 'CONFLICT');
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed', details?: unknown) {
    super(message, 422, 'VALIDATION_ERROR', details);
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests, please try again later') {
    super(message, 429, 'RATE_LIMIT_EXCEEDED');
  }
}

/** A wrong one-time code, with tries still left. */
export class InvalidOtpError extends BadRequestError {
  constructor(attemptsRemaining: number) {
    super('Invalid verification code');
    this.meta = { attemptsRemaining };
  }
}

/** The last try was used up and the code's session has ended. */
export class OtpAttemptsExhaustedError extends RateLimitError {
  constructor(message: string) {
    super(message);
    this.meta = { attemptsRemaining: 0 };
  }
}

export class InternalError extends AppError {
  constructor(message = 'An unexpected error occurred', code = 'INTERNAL_SERVER_ERROR') {
    super(message, 500, code, undefined, false);
  }
}

export interface ControllerFailure {
  statusCode: 400 | 404 | 500;
  code: string;
  message: string;
}

export function toAppError(error: unknown, failure: ControllerFailure): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    return new BadRequestError(
      error.issues[0]?.message ?? 'Validation failed',
      error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      'VALIDATION_ERROR',
    );
  }

  const message = (error as { message?: string } | null)?.message ?? failure.message;

  switch (failure.statusCode) {
    case 404:
      return new NotFoundError('Resource', { message, code: failure.code });
    case 500:
      return new InternalError(message, failure.code);
    default:
      return new BadRequestError(message, undefined, failure.code);
  }
}
