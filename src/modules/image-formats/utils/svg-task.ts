import { Resvg } from '@resvg/resvg-js';

import { ConverterFailure } from '@/modules/transformations/services/converter';

import { checkDimensions, FALLBACK_SVG_SIDE } from './image-limits';
import { sanitizeSvg } from './svg-sanitizer';

/** One SVG rasterization, as it is sent to a worker. */
export interface SvgTask {
  data: Uint8Array;
  /** The requested output size; the missing side follows the aspect ratio. */
  width?: number;
  height?: number;
}

export interface SvgResult {
  /** The rendered PNG. */
  png: Uint8Array;
  /** The box the image must end up in. */
  width: number;
  height: number;
}

/** Where the output box of an SVG comes from. */
export function svgBox(
  natural: { width: number; height: number },
  known: boolean,
  options: { width?: number; height?: number },
): [number, number] {
  const { width, height } = options;
  const usable =
    Number.isFinite(natural.width) &&
    Number.isFinite(natural.height) &&
    natural.width > 0 &&
    natural.height > 0;
  if (width !== undefined && height !== undefined) return [width, height];
  if (!usable) {
    return [width ?? FALLBACK_SVG_SIDE, height ?? FALLBACK_SVG_SIDE];
  }
  if (width !== undefined) {
    return [
      width,
      Math.max(1, Math.round((width * natural.height) / natural.width)),
    ];
  }
  if (height !== undefined) {
    return [
      Math.max(1, Math.round((height * natural.width) / natural.height)),
      height,
    ];
  }
  return known
    ? [Math.ceil(natural.width), Math.ceil(natural.height)]
    : [FALLBACK_SVG_SIDE, FALLBACK_SVG_SIDE];
}

/**
 * The CPU-bound part of an SVG conversion: sanitizing (XML parsing), parsing
 * with resvg, and rasterizing. All of it is synchronous, so it runs in a
 * worker thread that the pool can terminate at the deadline.
 * Throws `ConverterFailure`.
 */
export function runSvgTask({ data, width, height }: SvgTask): SvgResult {
  const { text, hasIntrinsicSize } = sanitizeSvg(
    Buffer.from(data.buffer, data.byteOffset, data.length),
  );
  const renderOptions = { logLevel: 'off' } as const;
  let natural: { width: number; height: number };
  try {
    const parsed = new Resvg(text, renderOptions);
    natural = { width: parsed.width, height: parsed.height };
  } catch {
    throw new ConverterFailure('invalid_input');
  }
  const [boxWidth, boxHeight] = svgBox(natural, hasIntrinsicSize, {
    width,
    height,
  });
  checkDimensions(boxWidth, boxHeight);

  const usable = natural.width > 0 && natural.height > 0;
  const byWidth =
    !usable || boxWidth / natural.width <= boxHeight / natural.height;
  try {
    const png = new Resvg(text, {
      ...renderOptions,
      fitTo: byWidth
        ? { mode: 'width', value: boxWidth }
        : { mode: 'height', value: boxHeight },
    })
      .render()
      .asPng();
    return { png, width: boxWidth, height: boxHeight };
  } catch {
    throw new ConverterFailure('conversion_failed');
  }
}
