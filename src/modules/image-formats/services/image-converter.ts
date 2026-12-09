import sharp from 'sharp';
import type { Readable } from 'stream';

import { TransformationType } from '@/modules/transformations/entities/transformation.entity';
import {
  ConverterFailure,
  type ConversionOutcome,
  type ConversionRequest,
  type Converter,
  type ConverterLimits,
} from '@/modules/transformations/services/converter';
import type { TaskRunner } from '@/modules/transformations/services/worker-pool';

import {
  DEFAULT_BACKGROUND,
  DEFAULT_QUALITY,
  type ImageOptions,
} from '../utils/image-options';
import { checkDimensions, MAX_PIXELS } from '../utils/image-limits';
import type { SvgResult, SvgTask } from '../utils/svg-task';

export const IMAGE_SOURCES = ['png', 'jpeg', 'svg'] as const;
export type ImageSource = (typeof IMAGE_SOURCES)[number];
export const IMAGE_TARGETS = ['png', 'jpeg'] as const;
export type ImageTarget = (typeof IMAGE_TARGETS)[number];

export const IMAGE_MEDIA: Record<
  ImageTarget,
  { contentType: string; extension: string }
> = {
  png: { contentType: 'image/png', extension: 'png' },
  jpeg: { contentType: 'image/jpeg', extension: 'jpeg' },
};

export { FALLBACK_SVG_SIDE, MAX_PIXELS } from '../utils/image-limits';

async function readInput(input: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const write = (request: ConversionRequest, data: Buffer): Promise<void> =>
  new Promise((resolve, reject) => {
    request.output.write(data, (error) => (error ? reject(error) : resolve()));
  });

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new ConverterFailure('timeout');
}

/** `#rrggbb` (validated before) as a colour for sharp. */
function colour(hex: string) {
  const value = Number.parseInt(hex.slice(1), 16);
  return {
    r: (value >> 16) & 0xff,
    g: (value >> 8) & 0xff,
    b: value & 0xff,
  };
}

/**
 * The last step of every direction: the image is encoded again from pixels, so
 * nothing of the input (EXIF, GPS, ICC, text chunks, file name) survives.
 * A jpeg has no alpha: transparency is flattened onto the background first.
 */
function encode(
  image: sharp.Sharp,
  target: ImageTarget,
  options: ImageOptions,
) {
  if (target === 'jpeg') {
    return image
      .flatten({ background: colour(options.background ?? DEFAULT_BACKGROUND) })
      .jpeg({ quality: options.quality ?? DEFAULT_QUALITY })
      .toBuffer();
  }
  return image.png().toBuffer();
}

/**
 * Whole seconds left until `deadline`, for sharp's `timeout` (an integer; zero
 * would mean "no limit", so at least one).
 */
const secondsLeft = (deadline: number): number =>
  Math.max(1, Math.ceil((deadline - Date.now()) / 1000));

/**
 * One direction between raster images and SVG, done by maintained libraries
 * (sharp for PNG/JPEG, resvg for SVG): no codec of our own. The converter
 * checks sizes before decoding, applies EXIF orientation, and re-encodes.
 *
 * Nothing CPU-bound runs on the main thread: the synchronous SVG work
 * (sanitizing, resvg) runs in a worker that is terminated at the deadline, and
 * every sharp pipeline carries the remaining time as its native `timeout`.
 */
export class ImageConverter implements Converter {
  readonly type = TransformationType.IMAGE;

  constructor(
    readonly source: ImageSource,
    readonly target: ImageTarget,
    readonly limits: ConverterLimits,
    private readonly svgRunner: TaskRunner<SvgTask, SvgResult>,
  ) {}

  async convert(request: ConversionRequest): Promise<ConversionOutcome> {
    const deadline = Date.now() + this.limits.timeoutMs;
    const data = await readInput(request.input);
    checkAborted(request.signal);
    const options = request.params as ImageOptions;
    const result =
      this.source === 'svg'
        ? await this.fromSvg(data, options, request.signal, deadline)
        : await this.fromRaster(data, options, deadline);
    checkAborted(request.signal);
    await write(request, result);
    return { ok: true, size: result.length, ...IMAGE_MEDIA[this.target] };
  }

  /** A failure of a sharp pipeline that ran out of time is a timeout, not bad input. */
  private failure(
    deadline: number,
    code: 'invalid_input' | 'conversion_failed',
  ) {
    return new ConverterFailure(Date.now() >= deadline ? 'timeout' : code);
  }

  private async fromRaster(
    data: Buffer,
    options: ImageOptions,
    deadline: number,
  ) {
    const input = {
      limitInputPixels: MAX_PIXELS,
      failOn: 'error',
    } as const;
    let header: sharp.Metadata;
    try {
      // Header only; our own limits are checked right after, so the size
      // limit of the decoder must not turn into a generic "invalid" here.
      header = await sharp(data, { limitInputPixels: false }).metadata();
    } catch {
      throw new ConverterFailure('invalid_input');
    }
    // The content, not the name, decides: a jpeg called .png is not a png.
    if (header.format !== this.source)
      throw new ConverterFailure('invalid_input');
    checkDimensions(header.width ?? 0, header.height ?? 0);
    try {
      // `rotate()` applies the EXIF orientation and drops the tag.
      const image = sharp(data, input)
        .timeout({ seconds: secondsLeft(deadline) })
        .rotate();
      return await encode(image, this.target, options);
    } catch {
      throw this.failure(deadline, 'invalid_input');
    }
  }

  private async fromSvg(
    data: Buffer,
    options: ImageOptions,
    signal: AbortSignal,
    deadline: number,
  ) {
    const { png, width, height } = await this.svgRunner.run(
      { data, width: options.width, height: options.height },
      { signal, deadline },
    );

    try {
      let image = sharp(Buffer.from(png.buffer, png.byteOffset, png.length), {
        limitInputPixels: MAX_PIXELS,
      }).timeout({ seconds: secondsLeft(deadline) });
      const rendered = await image.metadata();
      if (rendered.width !== width || rendered.height !== height) {
        // Both sizes given: exactly that size (stretched, no padding).
        image = image.resize({ width, height, fit: 'fill' });
      }
      return await encode(image, this.target, options);
    } catch {
      throw this.failure(deadline, 'conversion_failed');
    }
  }
}
