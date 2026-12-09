import { ConverterFailure } from '@/modules/transformations/services/converter';

export const MAX_SIDE = 4096;
export const MAX_PIXELS = 16_777_216;
/** Size of an SVG that declares neither a size nor a viewBox, and no option asks for one. */
export const FALLBACK_SVG_SIDE = 1024;

/** Dimensions and pixel count are checked from the header, before any decoding. */
export function checkDimensions(width: number, height: number): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1
  ) {
    throw new ConverterFailure('invalid_input');
  }
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new ConverterFailure('image_too_large');
  }
}
