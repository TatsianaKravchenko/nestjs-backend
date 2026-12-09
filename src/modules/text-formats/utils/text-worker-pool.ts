import { WorkerPool } from '@/modules/transformations/services/worker-pool';
import { workerFile } from '@/modules/transformations/utils/worker-file';

import type { TextTask } from './text-task';

/** DI token of the pool that runs the text conversions off the main thread. */
export const TEXT_WORKER_POOL = Symbol('TEXT_WORKER_POOL');

export const createTextWorkerPool = (
  size: number,
): WorkerPool<TextTask, Uint8Array> =>
  new WorkerPool({
    file: workerFile(__filename, 'text-worker'),
    size,
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
