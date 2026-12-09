import { parentPort } from 'worker_threads';

import { ConverterFailure } from './converter';

/**
 * The body of a worker script: answers every `{ id, payload }` message of the
 * pool with the handler's result, or with the safe code of its failure (a
 * library message never crosses the thread boundary). Does nothing outside a
 * worker thread.
 */
export function serveWorker<P, R>(handler: (payload: P) => R): void {
  const port = parentPort;
  if (!port) return;
  port.on('message', ({ id, payload }: { id: number; payload: P }) => {
    try {
      port.postMessage({ id, ok: true, result: handler(payload) });
    } catch (error) {
      port.postMessage({
        id,
        ok: false,
        code:
          error instanceof ConverterFailure ? error.code : 'conversion_failed',
      });
    }
  });
}
