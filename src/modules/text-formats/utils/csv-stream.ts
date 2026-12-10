import { CsvError, parse } from 'csv-parse';
import { Transform, type Readable, type Writable } from 'stream';
import { pipeline } from 'stream/promises';

import { ConverterFailure } from '@/modules/transformations/services/converter';
import { ByteLimitError } from '@/modules/transformations/utils/byte-limit';

import { CSV_PARSE_OPTIONS, type CsvRow } from './csv-model';

const BOM = '﻿';

const invalid = (error: unknown): ConverterFailure =>
  error instanceof ConverterFailure
    ? error
    : new ConverterFailure('invalid_input');

/**
 * Strict UTF-8 over chunks, with the rules of `decodeText`: invalid bytes are
 * an error (also one split across chunks), a BOM is allowed only at the very
 * start (and removed), and a document with no content is rejected.
 */
export function utf8Check(): Transform {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let first = true;
  let hasContent = false;
  const fail = (): never => {
    throw new ConverterFailure('invalid_input');
  };
  return new Transform({
    readableObjectMode: true,
    transform(chunk: Buffer, _encoding, callback) {
      try {
        let text = decoder.decode(chunk, { stream: true });
        if (first && text !== '') {
          first = false;
          if (text.startsWith(BOM)) text = text.slice(1);
        }
        if (text.includes(BOM)) fail();
        if (!hasContent && text.trim() !== '') hasContent = true;
        callback(null, text === '' ? undefined : text);
      } catch (error) {
        callback(invalid(error));
      }
    },
    flush(callback) {
      try {
        const rest = decoder.decode();
        if (rest.includes(BOM)) fail();
        if (!hasContent && rest.trim() === '') fail();
        callback(null, rest === '' ? undefined : rest);
      } catch (error) {
        callback(invalid(error));
      }
    },
  });
}

/**
 * Rows in, the text `JSON.stringify(rows, null, 2) + '\n'` out, one record at
 * a time: the output is byte-identical to the in-memory serializer.
 */
export function jsonArrayWriter(): Transform & { written: number } {
  let count = 0;
  const writer = Object.assign(
    new Transform({
      writableObjectMode: true,
      transform(row: CsvRow, _encoding, callback) {
        const item = JSON.stringify(row, null, 2).replace(/\n/g, '\n  ');
        const text = `${count++ === 0 ? '[\n  ' : ',\n  '}${item}`;
        writer.written += Buffer.byteLength(text);
        callback(null, text);
      },
      flush(callback) {
        const text = count === 0 ? '[]\n' : '\n]\n';
        writer.written += Buffer.byteLength(text);
        callback(null, text);
      },
    }),
    { written: 0 },
  );
  return writer;
}

/** Safe code for whatever stopped the stream. */
function failureOf(error: unknown, signal: AbortSignal): ConverterFailure {
  if (error instanceof ConverterFailure) return error;
  if (signal.aborted) return new ConverterFailure('timeout');
  if (error instanceof ByteLimitError) {
    return new ConverterFailure(error.code);
  }
  // csv-parse reports every malformed document as a `CsvError`.
  return new ConverterFailure(
    error instanceof CsvError ? 'invalid_input' : 'conversion_failed',
  );
}

/**
 * CSV to JSON without holding the document: the input is checked, parsed and
 * written record by record, so memory stays at a few chunks however large the
 * file is (the size limits still apply to input and output). Throws
 * `ConverterFailure`; the streams are destroyed on every failure. Resolves to
 * the bytes written.
 */
export async function streamCsvToJson(
  input: Readable,
  output: Writable,
  signal: AbortSignal,
): Promise<number> {
  const writer = jsonArrayWriter();
  try {
    await pipeline(
      input,
      utf8Check(),
      parse(CSV_PARSE_OPTIONS),
      writer,
      output,
      { signal },
    );
    return writer.written;
  } catch (error) {
    throw failureOf(error, signal);
  }
}
