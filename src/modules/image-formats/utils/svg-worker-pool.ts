import { WorkerPool } from '@/modules/transformations/services/worker-pool';
import { workerFile } from '@/modules/transformations/utils/worker-file';

import type { SvgResult, SvgTask } from './svg-task';

/** DI token of the pool that rasterizes SVGs off the main thread. */
export const SVG_WORKER_POOL = Symbol('SVG_WORKER_POOL');

export const createSvgWorkerPool = (
  size: number,
): WorkerPool<SvgTask, SvgResult> =>
  new WorkerPool({
    file: workerFile(__filename, 'svg-worker'),
    size,
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
