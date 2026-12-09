import { createSvgWorkerPool } from './svg-worker-pool';

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"><rect width="8" height="4" fill="red"/></svg>';

describe('svg worker (real worker thread)', () => {
  const pool = createSvgWorkerPool(1);
  afterAll(() => pool.destroy());

  it('sanitizes and rasterizes in the worker', async () => {
    const result = await pool.run(
      { data: Buffer.from(SVG), width: 16 },
      { deadline: Date.now() + 20_000 },
    );
    expect([result.width, result.height]).toEqual([16, 8]);
    expect(Buffer.from(result.png).subarray(1, 4).toString()).toBe('PNG');
  }, 30_000);

  it('reports a safe code for an invalid SVG', async () => {
    await expect(
      pool.run(
        { data: Buffer.from('<not-svg/>') },
        { deadline: Date.now() + 20_000 },
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' });
  }, 30_000);
});
