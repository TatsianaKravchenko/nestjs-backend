import { parseCsv, stringifyCsv } from './csv-model';
import { parseJson, stringifyJson, type JsonValue } from './json-model';
import { decodeText } from './text-codec';
import {
  csvToXmlTree,
  parseXml,
  stringifyXml,
  xmlTreeToCsvRows,
} from './xml-model';
import { parseYaml, stringifyYaml } from './yaml-model';

export const TEXT_FORMATS = ['csv', 'json', 'xml', 'yaml'] as const;
export type TextFormat = (typeof TEXT_FORMATS)[number];

/** One text conversion, as it is sent to a worker. */
export interface TextTask {
  source: TextFormat;
  target: TextFormat;
  data: Uint8Array;
}

/** Source text -> the data model that the target serializer understands. */
function toModel(source: TextFormat, target: TextFormat, text: string) {
  switch (source) {
    case 'csv': {
      const rows = parseCsv(text);
      return target === 'xml' ? csvToXmlTree(rows) : rows;
    }
    case 'xml':
      return target === 'csv'
        ? xmlTreeToCsvRows(parseXml(text, true))
        : parseXml(text);
    case 'json':
      return parseJson(text);
    case 'yaml':
      return parseYaml(text);
  }
}

function serialize(target: TextFormat, model: JsonValue): string {
  switch (target) {
    case 'csv':
      return stringifyCsv(model);
    case 'json':
      return stringifyJson(model);
    case 'xml':
      return stringifyXml(model);
    case 'yaml':
      return stringifyYaml(model);
  }
}

/**
 * The whole CPU-bound part of a text conversion (UTF-8 check, parse,
 * serialize). Synchronous by nature, so it runs in a worker thread that the
 * pool can terminate at the deadline. Throws `ConverterFailure`.
 */
export function runTextTask({ source, target, data }: TextTask): Uint8Array {
  const text = decodeText(
    Buffer.from(data.buffer, data.byteOffset, data.length),
  );
  const model = toModel(source, target, text);
  return Buffer.from(serialize(target, model), 'utf8');
}
