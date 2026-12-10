import { PassThrough, Readable, Writable } from 'stream';

import { ConverterFailure } from '@/modules/transformations/services/converter';

import { ByteLimitError } from '@/modules/transformations/utils/byte-limit';

import { parseCsv } from './csv-model';
import { streamCsvToJson } from './csv-stream';
import { stringifyJson } from './json-model';

const collect = () => {
  const chunks: Buffer[] = [];
  const output = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  return { output, text: () => Buffer.concat(chunks).toString('utf8') };
};

const run = async (
  input: Readable,
  signal: AbortSignal = new AbortController().signal,
) => {
  const sink = collect();
  const size = await streamCsvToJson(input, sink.output, signal);
  return { text: sink.text(), size };
};

const failure = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ConverterFailure);
    return (error as ConverterFailure).code;
  }
  throw new Error('expected a failure');
};

/** One byte per chunk: every multi-byte character is split. */
const bytewise = (data: Buffer) =>
  Readable.from([...data].map((byte) => Buffer.from([byte])));

describe('streamCsvToJson', () => {
  it.each([
    'name,age\nАнна,001\n"Bob, Jr.","say ""hi"""\n',
    'a,b\r\n1,2\r\n3,4\n',
    'a\n1\n\n2\n',
    'a,b\n',
    'a,b\n"multi\nline",x\n',
  ])('matches the in-memory conversion byte for byte: %j', async (csv) => {
    const { text, size } = await run(bytewise(Buffer.from(csv)));
    expect(text).toBe(stringifyJson(parseCsv(csv)));
    expect(size).toBe(Buffer.byteLength(text));
  });

  it('strips a leading BOM, even one split across chunks', async () => {
    const { text } = await run(bytewise(Buffer.from('\uFEFFa\n1\n')));
    expect(text).toBe(stringifyJson([{ a: '1' }]));
  });

  it.each([
    ['a BOM in the middle', 'a\n\uFEFF1\n'],
    ['an empty document', ''],
    ['only whitespace', ' \n\n'],
    ['a duplicate header', 'a,a\n1,2\n'],
    ['an empty header name', 'a,\n1,2\n'],
    ['a short record', 'a,b\n1\n'],
    ['a stray quote', 'a\n1"x\n'],
  ])('rejects %s as invalid_input', async (_label, csv) => {
    expect(await failure(run(Readable.from([Buffer.from(csv)])))).toBe(
      'invalid_input',
    );
  });

  it('rejects invalid UTF-8, also one cut off at the end', async () => {
    expect(
      await failure(run(Readable.from([Buffer.from([0x61, 0x0a, 0xff])]))),
    ).toBe('invalid_input');
    expect(
      await failure(
        run(Readable.from([Buffer.from('a\n1\n'), Buffer.from([0xd0])])),
      ),
    ).toBe('invalid_input');
  });

  it('times out when aborted and destroys the streams', async () => {
    const controller = new AbortController();
    const source = new PassThrough();
    const pending = run(source, controller.signal);
    source.write('a\n1\n');
    controller.abort();
    expect(await failure(pending)).toBe('timeout');
    expect(source.destroyed).toBe(true);
  });

  it('reports the output limit as output_too_large', async () => {
    const output = new Writable({
      write(_chunk, _encoding, callback) {
        const error = new ByteLimitError('output_too_large');
        callback(error);
      },
    });
    expect(
      await failure(
        streamCsvToJson(
          Readable.from([Buffer.from('a\n1\n')]),
          output,
          new AbortController().signal,
        ),
      ),
    ).toBe('output_too_large');
  });

  it('reports a failing output as conversion_failed', async () => {
    const output = new Writable({
      write: (_chunk, _encoding, callback) => callback(new Error('disk full')),
    });
    expect(
      await failure(
        streamCsvToJson(
          Readable.from([Buffer.from('a\n1\n')]),
          output,
          new AbortController().signal,
        ),
      ),
    ).toBe('conversion_failed');
  });

  it('streams a large file with bounded memory', async () => {
    const rows = 120_000;
    function* generate() {
      yield 'id,name,note\n';
      for (let i = 0; i < rows; i++) {
        yield `${i},name-${i},${'x'.repeat(40)}\n`;
      }
    }
    let bytes = 0;
    let lines = 0;
    const counting = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        for (const byte of chunk) if (byte === 10) lines += 1;
        callback();
      },
    });
    const before = process.memoryUsage().heapUsed;
    let peak = before;
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    }, 5);
    const size = await streamCsvToJson(
      Readable.from(generate(), { objectMode: false }),
      counting,
      new AbortController().signal,
    );
    clearInterval(sampler);

    expect(size).toBe(bytes);
    expect(bytes).toBeGreaterThan(10 * 1024 * 1024);
    // [ + 5 lines per record + ] ... the document itself is tens of MiB.
    expect(lines).toBe(rows * 5 + 2);
    expect(peak - before).toBeLessThan(40 * 1024 * 1024);
  }, 60_000);
});
