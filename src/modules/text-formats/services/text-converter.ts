import { TransformationType } from '@/modules/transformations/entities/transformation.entity';
import {
  ConverterFailure,
  type ConversionOutcome,
  type ConversionRequest,
  type Converter,
  type ConverterLimits,
} from '@/modules/transformations/services/converter';
import type { TaskRunner } from '@/modules/transformations/services/worker-pool';

import { streamCsvToJson } from '../utils/csv-stream';
import { readInput } from '../utils/text-codec';
import {
  TEXT_FORMATS,
  type TextFormat,
  type TextTask,
} from '../utils/text-task';

export { TEXT_FORMATS, type TextFormat };

export const TEXT_MEDIA: Record<
  TextFormat,
  { contentType: string; extension: string }
> = {
  csv: { contentType: 'text/csv', extension: 'csv' },
  json: { contentType: 'application/json', extension: 'json' },
  xml: { contentType: 'application/xml', extension: 'xml' },
  yaml: { contentType: 'application/yaml', extension: 'yaml' },
};

const write = (request: ConversionRequest, data: Buffer): Promise<void> =>
  new Promise((resolve, reject) => {
    request.output.write(data, (error) => (error ? reject(error) : resolve()));
  });

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new ConverterFailure('timeout');
}

/**
 * One direction between two text formats. Parsing and serializing are done by
 * maintained libraries, but not on this thread: they are synchronous, so they
 * run in a worker (`runner`) that is terminated when the conversion's deadline
 * passes or the request is aborted. This class reads the input, hands it over
 * and writes the result. CSV to JSON is the exception: it is streamed record by
 * record on this thread (asynchronously, in chunks), so it is not held in
 * memory at all.
 */
export class TextConverter implements Converter {
  readonly type = TransformationType.FILE;

  constructor(
    readonly source: TextFormat,
    readonly target: TextFormat,
    readonly limits: ConverterLimits,
    private readonly runner: TaskRunner<TextTask, Uint8Array>,
  ) {}

  async convert(request: ConversionRequest): Promise<ConversionOutcome> {
    if (this.source === 'csv' && this.target === 'json') {
      // Rows pass through one at a time; nothing needs a worker or a full copy.
      const size = await streamCsvToJson(
        request.input,
        request.output,
        request.signal,
      );
      return { ok: true, size, ...TEXT_MEDIA.json };
    }
    const deadline = Date.now() + this.limits.timeoutMs;
    const data = await readInput(request.input);
    checkAborted(request.signal);
    const converted = await this.runner.run(
      { source: this.source, target: this.target, data },
      { signal: request.signal, deadline },
    );
    checkAborted(request.signal);
    const result = Buffer.from(
      converted.buffer,
      converted.byteOffset,
      converted.length,
    );
    await write(request, result);
    return { ok: true, size: result.length, ...TEXT_MEDIA[this.target] };
  }
}
