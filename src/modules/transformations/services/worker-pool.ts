import { extname } from 'path';
import { Worker, type ResourceLimits } from 'worker_threads';

import { ConverterFailure, type ConverterErrorCode } from './converter';

export interface RunOptions {
  /** Aborting it cancels the task; a running worker is terminated. */
  signal?: AbortSignal;
  /** Epoch milliseconds. Passing it terminates the worker (`timeout`). */
  deadline?: number;
}

/** Runs CPU-bound work somewhere other than the caller's thread. */
export interface TaskRunner<P, R> {
  run(payload: P, options?: RunOptions): Promise<R>;
  /** Optional: start the first worker ahead of the first request. */
  warm?(): void;
}

export interface WorkerPoolOptions {
  /** Worker script: a compiled `.js` file, or a `.ts` file under ts-jest. */
  file: string;
  /** Upper bound of live workers. */
  size: number;
  /** Heap limit of one worker; running out of it fails the task, not the process. */
  resourceLimits?: ResourceLimits;
}

type Reply<R> =
  | { id: number; ok: true; result: R }
  | { id: number; ok: false; code: ConverterErrorCode };

interface Slot<P, R> {
  worker: Worker;
  task?: Task<P, R>;
}

interface Task<P, R> {
  id: number;
  payload: P;
  resolve: (value: R) => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  timer?: NodeJS.Timeout;
  deadline?: number;
}

/** When the worker script is TypeScript (Jest), the worker must compile it itself. */
const TS_EXEC_ARGV = [
  '-r',
  'ts-node/register/transpile-only',
  '-r',
  'tsconfig-paths/register',
];

/**
 * A small `worker_threads` pool with a hard deadline per task. A task that is
 * still running at its deadline (or whose signal aborts) gets its worker
 * terminated, which stops even a synchronous infinite loop and frees its CPU
 * and memory at once; the pool spawns a fresh worker when it is needed again.
 * Workers are created lazily, never keep the process alive, and are all
 * terminated by `destroy` (on module shutdown).
 */
export class WorkerPool<P, R> implements TaskRunner<P, R> {
  private readonly slots = new Set<Slot<P, R>>();
  private readonly idle: Slot<P, R>[] = [];
  private readonly queue: Task<P, R>[] = [];
  private destroyed = false;
  private nextId = 0;

  constructor(private readonly options: WorkerPoolOptions) {}

  get stats(): { workers: number; idle: number; queued: number } {
    return {
      workers: this.slots.size,
      idle: this.idle.length,
      queued: this.queue.length,
    };
  }

  warm(): void {
    if (!this.destroyed && this.slots.size === 0) this.idle.push(this.spawn());
  }

  run(payload: P, options: RunOptions = {}): Promise<R> {
    if (this.destroyed) {
      return Promise.reject(new ConverterFailure('dependency_unavailable'));
    }
    if (
      options.signal?.aborted ||
      (options.deadline !== undefined && options.deadline <= Date.now())
    ) {
      return Promise.reject(new ConverterFailure('timeout'));
    }
    return new Promise<R>((resolve, reject) => {
      const task: Task<P, R> = {
        id: this.nextId++,
        payload,
        resolve,
        reject,
        signal: options.signal,
        deadline: options.deadline,
      };
      if (options.signal) {
        task.onAbort = () => this.cancel(task);
        options.signal.addEventListener('abort', task.onAbort, { once: true });
      }
      this.queue.push(task);
      this.pump();
    });
  }

  /** Terminates every worker and fails what is queued or running. */
  async destroy(): Promise<void> {
    this.destroyed = true;
    const pending = [...this.queue.splice(0)];
    const stops: Promise<void>[] = [];
    for (const slot of [...this.slots]) {
      if (slot.task) pending.push(slot.task);
      stops.push(this.discard(slot));
    }
    for (const task of pending) {
      this.settle(task);
      task.reject(new ConverterFailure('dependency_unavailable'));
    }
    await Promise.all(stops);
  }

  onModuleDestroy(): Promise<void> {
    return this.destroy();
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const slot =
        this.idle.pop() ??
        (this.slots.size < this.options.size ? this.spawn() : undefined);
      if (!slot) return;
      this.start(slot, this.queue.shift() as Task<P, R>);
    }
  }

  private spawn(): Slot<P, R> {
    const { file, resourceLimits } = this.options;
    const worker = new Worker(file, {
      execArgv: extname(file) === '.ts' ? TS_EXEC_ARGV : undefined,
      resourceLimits,
    });
    worker.unref();
    const slot: Slot<P, R> = { worker };
    this.slots.add(slot);
    worker.on('message', (reply: Reply<R>) => this.onReply(slot, reply));
    // A crash (out of memory, a bug in the script) fails only the running task.
    worker.on('error', () => this.crash(slot));
    worker.on('exit', () => this.crash(slot));
    return slot;
  }

  private start(slot: Slot<P, R>, task: Task<P, R>): void {
    slot.task = task;
    if (task.deadline !== undefined) {
      task.timer = setTimeout(
        () => this.expire(slot, task),
        Math.max(0, task.deadline - Date.now()),
      );
    }
    slot.worker.postMessage({ id: task.id, payload: task.payload });
  }

  private onReply(slot: Slot<P, R>, reply: Reply<R>): void {
    const task = slot.task;
    if (!task || task.id !== reply.id) return;
    this.settle(task);
    slot.task = undefined;
    this.idle.push(slot);
    if (reply.ok) task.resolve(reply.result);
    else task.reject(new ConverterFailure(reply.code));
    this.pump();
  }

  /** The deadline passed while the worker was still busy. */
  private expire(slot: Slot<P, R>, task: Task<P, R>): void {
    if (slot.task === task) this.fail(slot, task, 'timeout');
  }

  private cancel(task: Task<P, R>): void {
    const queued = this.queue.indexOf(task);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      this.settle(task);
      task.reject(new ConverterFailure('timeout'));
      return;
    }
    for (const slot of this.slots) {
      if (slot.task === task) {
        this.fail(slot, task, 'timeout');
        return;
      }
    }
  }

  private crash(slot: Slot<P, R>): void {
    if (!this.slots.has(slot)) return;
    const task = slot.task;
    void this.discard(slot);
    if (task) {
      this.settle(task);
      task.reject(new ConverterFailure('conversion_failed'));
    }
    this.pump();
  }

  private fail(
    slot: Slot<P, R>,
    task: Task<P, R>,
    code: ConverterErrorCode,
  ): void {
    this.settle(task);
    void this.discard(slot);
    task.reject(new ConverterFailure(code));
    this.pump();
  }

  /** Removes the worker from the pool and terminates it. */
  private async discard(slot: Slot<P, R>): Promise<void> {
    this.slots.delete(slot);
    slot.task = undefined;
    const at = this.idle.indexOf(slot);
    if (at >= 0) this.idle.splice(at, 1);
    try {
      await slot.worker.terminate();
    } catch {
      // Already gone.
    }
  }

  private settle(task: Task<P, R>): void {
    clearTimeout(task.timer);
    if (task.signal && task.onAbort) {
      task.signal.removeEventListener('abort', task.onAbort);
    }
  }
}

/** Runs the handler on the calling thread. For unit tests of converters only. */
export function inlineRunner<P, R>(
  handler: (payload: P) => R,
): TaskRunner<P, R> {
  return { run: (payload) => Promise.resolve().then(() => handler(payload)) };
}
