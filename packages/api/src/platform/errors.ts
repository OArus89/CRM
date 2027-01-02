import type { ErrorCode, ErrorResponse } from '@motoservice/contracts';
import { IdempotencyKeyReusedError } from '@motoservice/db';
import type { FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';

/** An error with a known code and HTTP status, sent to the client as an `Error` response. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;

  constructor(code: ErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function errorBody(code: ErrorCode, message: string): ErrorResponse {
  return { error: { code, message } };
}

/** A Fastify error about the request itself, such as an unparsable body (4xx). */
function isClientError(error: unknown): error is Error & { statusCode: number } {
  if (!(error instanceof Error) || !('statusCode' in error)) return false;
  const { statusCode } = error;
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500;
}

/** Every error leaves as an `Error` response, and nothing internal leaks into it. */
export function installErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.status(error.statusCode).send(errorBody(error.code, error.message));
    }
    // A client's bug: the key of another request, or of another device (postOnce).
    if (error instanceof IdempotencyKeyReusedError) {
      return reply.status(422).send(errorBody('IDEMPOTENCY_KEY_REUSED', error.message));
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply
        .status(400)
        .send(errorBody('VALIDATION_FAILED', 'The request does not match the API schema'));
    }
    if (!isResponseSerializationError(error) && isClientError(error)) {
      return reply.status(error.statusCode).send(errorBody('BAD_REQUEST', error.message));
    }
    request.log.error({ err: error }, 'request failed');
    return reply.status(500).send(errorBody('INTERNAL', 'Internal server error'));
  });

  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send(errorBody('NOT_FOUND', `No route ${request.method} ${request.url}`)),
  );
}
