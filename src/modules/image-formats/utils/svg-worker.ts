import { serveWorker } from '@/modules/transformations/services/worker-entry';

import { runSvgTask } from './svg-task';

serveWorker(runSvgTask);
