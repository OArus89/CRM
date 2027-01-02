import { errorResponse } from '@motoservice/contracts';
import { IdempotencyKeyReusedError } from '@motoservice/db';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ApiError, installErrorHandlers } from './errors.ts';

async function answerTo(error: Error) {
  const app = Fastify();
  installErrorHandlers(app);
  app.get('/fails', () => {
    throw error;
  });
  const response = await app.inject({ method: 'GET', url: '/fails' });
  await app.close();
  return { status: response.statusCode, error: errorResponse.parse(response.json()).error };
}

describe('error responses', () => {
  it('send an ApiError with its code and status', async () => {
    expect(await answerTo(new ApiError('CONFLICT', 409, 'Read it again'))).toEqual({
      status: 409,
      error: { code: 'CONFLICT', message: 'Read it again' },
    });
  });

  it('answer an Idempotency-Key used for another request with IDEMPOTENCY_KEY_REUSED', async () => {
    const answer = await answerTo(new IdempotencyKeyReusedError('Idempotency-Key k was used'));

    expect(answer.status).toBe(422);
    expect(answer.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('never leak an unexpected error', async () => {
    expect(await answerTo(new Error('secret detail'))).toEqual({
      status: 500,
      error: { code: 'INTERNAL', message: 'Internal server error' },
    });
  });
});
