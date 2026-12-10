import { Injectable } from '@nestjs/common';

import { ConfigService } from '@/core/config/config.service';

export const DEFAULT_MAX_CONCURRENT_CONVERSIONS = 4;

interface Waiter {
  grant(): void;
  cancel(): void;
}

export interface AcquireOptions {
  /** How long a request may wait for a permit before it is a timeout. */
  timeoutMs: number;
  /** Aborted when the client goes away: the wait ends without a permit. */
  signal?: AbortSignal;
}

/**
 * Counting semaphore: at most `max` holders at a time, the rest wait in
 * arrival order. A permit is handed straight to the next waiter on release, so
 * the count of holders never exceeds `max`.
 */
export class Semaphore {
  private held = 0;
  private readonly queue: Waiter[] = [];

  constructor(readonly max: number) {}

  get active(): number {
    return this.held;
  }

  get waiting(): number {
    return this.queue.length;
  }

  /**
   * Resolves to a release function, or to `null` when the wait timed out or
   * was aborted (nothing is held then). The release function is idempotent.
   */
  acquire({ timeoutMs, signal }: AcquireOptions): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null);
    if (this.held < this.max) {
      this.held += 1;
      return Promise.resolve(this.releaser());
    }
    return new Promise((resolve) => {
      const onAbort = () => waiter.cancel();
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const waiter: Waiter = {
        grant: () => {
          cleanup();
          resolve(this.releaser());
        },
        cancel: () => {
          cleanup();
          const index = this.queue.indexOf(waiter);
          if (index >= 0) this.queue.splice(index, 1);
          resolve(null);
        },
      };
      const timer = setTimeout(() => waiter.cancel(), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(waiter);
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) next.grant();
      else this.held -= 1;
    };
  }
}

/**
 * Instance-wide bound on conversions that run at the same time
 * (`TRANSFORM_MAX_CONCURRENT_CONVERSIONS`), shared by every format module.
 * Tree formats (JSON, YAML, XML) and images are held in memory while they are
 * converted, so the bound is what keeps parallel requests from exhausting it.
 */
@Injectable()
export class ConversionLimiter {
  private readonly semaphore: Semaphore;

  constructor(config: ConfigService) {
    const configured = Number(
      config.get('TRANSFORM_MAX_CONCURRENT_CONVERSIONS'),
    );
    this.semaphore = new Semaphore(
      Number.isInteger(configured) && configured >= 1
        ? configured
        : DEFAULT_MAX_CONCURRENT_CONVERSIONS,
    );
  }

  get max(): number {
    return this.semaphore.max;
  }

  get active(): number {
    return this.semaphore.active;
  }

  get waiting(): number {
    return this.semaphore.waiting;
  }

  acquire(options: AcquireOptions): Promise<(() => void) | null> {
    return this.semaphore.acquire(options);
  }
}
