import { TMeta } from '../utils/sendResponse';
import type { ErrorMeta } from '../utils/errors';

export interface ErrorSource {
  path: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  statusCode: number;
  message: string;
  code: string;
  errorSources: ErrorSource[];
  /** Matches the `X-Request-Id` header and the server logs. */
  requestId?: string;
  meta?: ErrorMeta;
  stack?: string;
}

export interface PaginationQuery {
  page?: number;
  limit?: number;
}

export interface ErrorResponseOptions {
  errorSources?: ErrorSource[];
  requestId?: string;
  meta?: ErrorMeta;
  stack?: string;
}

export function errorResponse(
  statusCode: number,
  message: string,
  code: string,
  options: ErrorResponseOptions = {},
): ApiErrorResponse {
  const { errorSources, requestId, meta, stack } = options;
  return {
    success: false,
    statusCode,
    message,
    code,
    errorSources: errorSources && errorSources.length > 0 ? errorSources : [{ path: '', message }],
    ...(requestId !== undefined && { requestId }),
    ...(meta !== undefined && { meta }),
    ...(stack !== undefined && { stack }),
  };
}

export function buildPaginationMeta(total: number, page: number, limit: number): TMeta {
  return {
    page,
    limit,
    total,
    totalPage: Math.ceil(total / limit),
  };
}
