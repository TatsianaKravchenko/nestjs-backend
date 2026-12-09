import { serveWorker } from '@/modules/transformations/services/worker-entry';

import { runTextTask } from './text-task';

serveWorker(runTextTask);
