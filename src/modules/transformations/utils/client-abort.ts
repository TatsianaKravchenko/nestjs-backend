import type { FastifyReply } from 'fastify';

/**
 * Aborts when the client's connection closes before the response was fully
 * written (a normal close after the response does not abort).
 */
export function clientAbortSignal(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller.signal;
}
