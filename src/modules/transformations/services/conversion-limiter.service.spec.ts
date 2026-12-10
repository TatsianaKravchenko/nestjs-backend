import { ConversionLimiter, Semaphore } from './conversion-limiter.service';

const config = (value: unknown) =>
  ({
    get: (key: string) =>
      key === 'TRANSFORM_MAX_CONCURRENT_CONVERSIONS' ? value : undefined,
  }) as never;

describe('Semaphore', () => {
  it('grants up to max permits at once and queues the rest in order', async () => {
    const semaphore = new Semaphore(2);
    const a = await semaphore.acquire({ timeoutMs: 1000 });
    const b = await semaphore.acquire({ timeoutMs: 1000 });
    const order: string[] = [];
    const c = semaphore
      .acquire({ timeoutMs: 1000 })
      .then((release) => (order.push('c'), release));
    const d = semaphore
      .acquire({ timeoutMs: 1000 })
      .then((release) => (order.push('d'), release));

    expect(semaphore.active).toBe(2);
    expect(semaphore.waiting).toBe(2);

    a?.();
    const releaseC = await c;
    expect(order).toEqual(['c']);
    expect(semaphore.active).toBe(2);

    b?.();
    const releaseD = await d;
    expect(order).toEqual(['c', 'd']);

    releaseC?.();
    releaseD?.();
    expect(semaphore.active).toBe(0);
    expect(semaphore.waiting).toBe(0);
  });

  it('releasing twice gives back only one permit', async () => {
    const semaphore = new Semaphore(1);
    const release = await semaphore.acquire({ timeoutMs: 1000 });
    release?.();
    release?.();
    expect(semaphore.active).toBe(0);
    const again = await semaphore.acquire({ timeoutMs: 1000 });
    const blocked = await semaphore.acquire({ timeoutMs: 20 });
    expect(blocked).toBeNull();
    again?.();
  });

  it('a waiter that times out gets no permit and leaves the queue', async () => {
    const semaphore = new Semaphore(1);
    const held = await semaphore.acquire({ timeoutMs: 1000 });
    expect(await semaphore.acquire({ timeoutMs: 20 })).toBeNull();
    expect(semaphore.waiting).toBe(0);
    expect(semaphore.active).toBe(1);
    held?.();
    expect(semaphore.active).toBe(0);
  });

  it('a waiter whose signal aborts gets no permit and leaves the queue', async () => {
    const semaphore = new Semaphore(1);
    const held = await semaphore.acquire({ timeoutMs: 1000 });
    const controller = new AbortController();
    const waiting = semaphore.acquire({
      timeoutMs: 5000,
      signal: controller.signal,
    });
    controller.abort();
    expect(await waiting).toBeNull();
    expect(semaphore.waiting).toBe(0);
    held?.();
    expect(semaphore.active).toBe(0);
  });

  it('an already aborted signal never takes a permit', async () => {
    const semaphore = new Semaphore(1);
    const controller = new AbortController();
    controller.abort();
    expect(
      await semaphore.acquire({ timeoutMs: 1000, signal: controller.signal }),
    ).toBeNull();
    expect(semaphore.active).toBe(0);
  });

  it('a timed-out waiter does not swallow the next permit', async () => {
    const semaphore = new Semaphore(1);
    const held = await semaphore.acquire({ timeoutMs: 1000 });
    const first = semaphore.acquire({ timeoutMs: 20 });
    const second = semaphore.acquire({ timeoutMs: 1000 });
    expect(await first).toBeNull();
    held?.();
    const release = await second;
    expect(release).not.toBeNull();
    expect(semaphore.active).toBe(1);
    release?.();
    expect(semaphore.active).toBe(0);
  });
});

describe('ConversionLimiter', () => {
  it.each([
    [3, 3],
    ['8', 8],
    [undefined, 4],
    [0, 4],
    ['x', 4],
  ])('configured %p gives %p', (value, expected) => {
    expect(new ConversionLimiter(config(value)).max).toBe(expected);
  });
});
