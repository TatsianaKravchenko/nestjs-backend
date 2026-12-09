import { ConverterFailure } from '@/modules/transformations/services/converter';

import { runTextTask } from './text-task';
import { createTextWorkerPool } from './text-worker-pool';

const bytes = (text: string) => Buffer.from(text, 'utf8');
const text = (data: Uint8Array) => Buffer.from(data).toString('utf8');

describe('text worker (real worker thread)', () => {
  const pool = createTextWorkerPool(1);
  afterAll(() => pool.destroy());

  it('converts in the worker, the same as in process', async () => {
    const task = {
      source: 'csv',
      target: 'json',
      data: bytes('a,b\n1,2\n'),
    } as const;
    const converted = await pool.run(task, { deadline: Date.now() + 20_000 });
    expect(text(converted)).toBe(text(runTextTask(task)));
    expect(JSON.parse(text(converted))).toEqual([{ a: '1', b: '2' }]);
  }, 30_000);

  it('reports the safe code of a failure, not the library message', async () => {
    const failed = pool.run(
      { source: 'json', target: 'yaml', data: bytes('{"secret": ,}') },
      { deadline: Date.now() + 20_000 },
    );
    await expect(failed).rejects.toBeInstanceOf(ConverterFailure);
    await expect(failed).rejects.toMatchObject({ code: 'invalid_input' });
  }, 30_000);
});
