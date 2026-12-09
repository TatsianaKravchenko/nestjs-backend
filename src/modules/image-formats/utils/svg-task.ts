import { dirname, join } from 'path';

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

const FONT_DIR = join(
  dirname(require.resolve('dejavu-fonts-ttf/package.json')),
  'ttf',
);

/**
 * Fixed fonts, so `<text>` renders the same on every host and resvg never
 * scans the system fonts (seconds per instance).
 */
export const BASE_RENDER_OPTIONS = {
  logLevel: 'off',
  font: {
    loadSystemFonts: false,
    fontFiles: [
      'DejaVuSans.ttf',
      'DejaVuSans-Bold.ttf',
      'DejaVuSans-Oblique.ttf',
      'DejaVuSans-BoldOblique.ttf',
      'DejaVuSerif.ttf',
      'DejaVuSerif-Bold.ttf',
      'DejaVuSansMono.ttf',
      'DejaVuSansMono-Bold.ttf',
    ].map((file) => join(FONT_DIR, file)),
    defaultFontFamily: 'DejaVu Sans',
    sansSerifFamily: 'DejaVu Sans',
    serifFamily: 'DejaVu Serif',
    monospaceFamily: 'DejaVu Sans Mono',
  },
} as const;

const escapeAttribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/**
 * The root element alone. Its natural size comes from these attributes, so the
 * size can be read without parsing the content a second time.
 */
const sizeProbe = (attributes: Record<string, string>): string =>
  `<svg ${Object.entries(attributes)
    .map(([name, value]) => `${name}="${escapeAttribute(value)}"`)
    .join(' ')}/>`;

/**
 * The CPU-bound part of an SVG conversion: sanitizing (XML parsing), parsing
 * with resvg, and rasterizing. All of it is synchronous, so it runs in a
 * worker thread that the pool can terminate at the deadline.
 * Throws `ConverterFailure`.
 *
 * resvg-js fixes the output scale when the instance is built, so the scale has
 * to be known first. With a size on the root it is read from a content-free
 * probe, and the real document is parsed once, with the final `fitTo`. Without
 * one the size comes from the content, which takes one more parse.
 */
export function runSvgTask({ data, width, height }: SvgTask): SvgResult {
  const { text, hasIntrinsicSize, rootAttributes } = sanitizeSvg(
    Buffer.from(data.buffer, data.byteOffset, data.length),
  );
  let natural: { width: number; height: number };
  try {
    const parsed = new Resvg(
      hasIntrinsicSize ? sizeProbe(rootAttributes) : text,
      BASE_RENDER_OPTIONS,
    );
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
      ...BASE_RENDER_OPTIONS,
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
