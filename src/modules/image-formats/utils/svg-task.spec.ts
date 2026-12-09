import type { ResvgRenderOptions } from '@resvg/resvg-js';
import sharp from 'sharp';

import { BASE_RENDER_OPTIONS, runSvgTask } from './svg-task';

const constructed: string[] = [];

jest.mock('@resvg/resvg-js', () => {
  const actual =
    jest.requireActual<typeof import('@resvg/resvg-js')>('@resvg/resvg-js');
  class SpyResvg extends actual.Resvg {
    constructor(svg: string | Buffer, options?: ResvgRenderOptions | null) {
      super(svg, options);
      constructed.push(String(svg));
    }
  }
  return { ...actual, Resvg: SpyResvg };
});

const svg = (attributes: string, body = '') =>
  new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`,
  );

const opaquePixels = async (png: Uint8Array): Promise<number> => {
  const { data } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let count = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count++;
  return count;
};

const TEXT =
  '<text x="2" y="30" font-size="28" font-family="Arial" fill="black">Hi</text>';

describe('runSvgTask', () => {
  beforeEach(() => {
    constructed.length = 0;
  });

  it('never loads system fonts and uses the bundled ones', () => {
    expect(BASE_RENDER_OPTIONS.font.loadSystemFonts).toBe(false);
    expect(BASE_RENDER_OPTIONS.font.fontFiles.length).toBeGreaterThan(0);
  });

  it('renders <text> with the bundled font, even for an unknown family', async () => {
    const result = runSvgTask({
      data: svg('width="80" height="40"', TEXT),
    });
    expect(result).toMatchObject({ width: 80, height: 40 });
    expect(await opaquePixels(result.png)).toBeGreaterThan(20);
  });

  it('does not take long to start (no system font scan)', () => {
    const started = Date.now();
    runSvgTask({ data: svg('width="80" height="40"', TEXT) });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('parses the document once when the root declares a size', () => {
    const body = '<rect width="10" height="10"/>';
    const result = runSvgTask({
      data: svg('width="40" height="20"', body),
      width: 80,
    });
    expect(result).toMatchObject({ width: 80, height: 40 });
    const withContent = constructed.filter((text) => text.includes(body));
    expect(withContent).toHaveLength(1);
    expect(constructed).toHaveLength(2);
  });

  it('keeps the exact box with both sides given', () => {
    const result = runSvgTask({
      data: svg('width="40" height="20"', '<rect width="40" height="20"/>'),
      width: 100,
      height: 100,
    });
    expect(result).toMatchObject({ width: 100, height: 100 });
  });

  it('reads the size from a viewBox', () => {
    const result = runSvgTask({ data: svg('viewBox="0 0 30 10"') });
    expect(result).toMatchObject({ width: 30, height: 10 });
  });

  it('rejects an svg that is not well-formed', () => {
    expect(() =>
      runSvgTask({ data: new TextEncoder().encode('<svg><rect></svg>') }),
    ).toThrow();
  });
});
