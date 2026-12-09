import { join } from 'path';
import { setTimeout as sleep } from 'timers/promises';

import { ConverterFailure } from './converter';
import { WorkerPool } from './worker-pool';

const FILE = join(__dirname, '../../../../test/fixtures/stall-worker.js');

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof ConverterFailure ? error.code : 'unexpected';
  }
};

describe('WorkerPool', () => {
  let pool: WorkerPool<string, string>;
  const make = (size = 1) => (pool = new WorkerPool({ file: FILE, size }));

  afterEach(() => pool.destroy());

  it('returns the result of the worker and reuses it', async () => {
    make();
    expect(await pool.run('a')).toBe('a');
    expect(await pool.run('b')).toBe('b');
    expect(pool.stats).toEqual({ workers: 1, idle: 1, queued: 0 });
  });

  it('turns a failure code of the worker into a ConverterFailure', async () => {
    make();
    expect(await codeOf(pool.run('fail'))).toBe('invalid_input');
    expect(await pool.run('still works')).toBe('still works');
  });

  it('terminates a stalled worker at the deadline and recovers', async () => {
    make();
    const started = Date.now();
    const code = await codeOf(pool.run('stall', { deadline: started + 300 }));
    const took = Date.now() - started;

    expect(code).toBe('timeout');
    expect(took).toBeGreaterThanOrEqual(250);
    expect(took).toBeLessThan(3000);
    expect(pool.stats.workers).toBe(0); // the spinning thread is gone
    expect(await pool.run('next')).toBe('next'); // a fresh worker takes over
  });

  it('keeps the calling thread responsive while a worker spins', async () => {
    make();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    const code = await codeOf(
      pool.run('stall', { deadline: Date.now() + 500 }),
    );
    clearInterval(timer);

    expect(code).toBe('timeout');
    // A blocked event loop would have fired almost none of ~50 ticks.
    expect(ticks).toBeGreaterThan(15);
  });

  it('terminates a running worker when the signal aborts', async () => {
    make();
    const controller = new AbortController();
    const pending = codeOf(pool.run('stall', { signal: controller.signal }));
    await sleep(100);
    controller.abort();

    expect(await pending).toBe('timeout');
    expect(pool.stats.workers).toBe(0);
  });

  it('rejects at once when already aborted or past the deadline', async () => {
    make();
    const aborted = new AbortController();
    aborted.abort();
    expect(await codeOf(pool.run('a', { signal: aborted.signal }))).toBe(
      'timeout',
    );
    expect(await codeOf(pool.run('a', { deadline: Date.now() - 1 }))).toBe(
      'timeout',
    );
    expect(pool.stats.workers).toBe(0);
  });

  it('drops an aborted task from the queue without touching the running one', async () => {
    make(1);
    const first = pool.run('first');
    const controller = new AbortController();
    const queued = codeOf(pool.run('second', { signal: controller.signal }));
    expect(pool.stats.queued).toBe(1);
    controller.abort();

    expect(await queued).toBe('timeout');
    expect(await first).toBe('first');
    expect(pool.stats.queued).toBe(0);
  });

  it('runs queued tasks as workers become free', async () => {
    make(2);
    const results = await Promise.all(
      ['a', 'b', 'c', 'd'].map((x) => pool.run(x)),
    );
    expect(results).toEqual(['a', 'b', 'c', 'd']);
    expect(pool.stats.workers).toBeLessThanOrEqual(2);
  });

  it('fails only the running task when its worker crashes', async () => {
    make();
    expect(await codeOf(pool.run('crash'))).toBe('conversion_failed');
    expect(await pool.run('after')).toBe('after');
  });

  it('terminates every worker on destroy and fails what is pending', async () => {
    make(1);
    const running = codeOf(pool.run('stall'));
    const queued = codeOf(pool.run('queued'));
    await sleep(100);
    await pool.destroy();

    expect(await running).toBe('dependency_unavailable');
    expect(await queued).toBe('dependency_unavailable');
    expect(pool.stats.workers).toBe(0);
    expect(await codeOf(pool.run('late'))).toBe('dependency_unavailable');
  });
});
