import { HttpException } from '@nestjs/common';
import type { MultipartFile } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import { createReadStream, createWriteStream } from 'fs';
import type { Readable } from 'stream';
import { pipeline } from 'stream/promises';

import {
  invalidRequest,
  unsupportedMediaType,
} from '@/modules/auth/errors/auth.errors';

import {
  TempStorageService,
  type Workspace,
} from '../services/temp-storage.service';
import { ByteLimit, ByteLimitError } from './byte-limit';
import { classifyInputError, toHttpException } from './transformation-errors';

export interface UploadedFile {
  filename: string;
  mimetype: string;
  /** Bytes received; at most the input limit unless `truncated`. */
  size: number;
  /** The client sent more than the input limit (the temp file is gone). */
  truncated: boolean;
  /** Reads the spooled file from disk. Not available when `truncated`. */
  open(): Readable;
  /** Removes the temp file. Safe to call repeatedly. */
  dispose(): Promise<void>;
}

export interface Upload {
  /** Text fields, in whatever order they arrived. */
  fields: Record<string, string>;
  file: UploadedFile;
  /**
   * The body held something it must not: an unknown or repeated field, a
   * second file, or more parts than the limits allow. The request is a 400.
   */
  violation: boolean;
}

// Above what a valid request needs (a few fields and one file), so that an
// extra part is seen and reported as a violation instead of being cut off.
const FIELD_LIMIT = 8;
const FILE_LIMIT = 2;
const PART_LIMIT = 10;
const LIMIT_CODES = new Set([
  'FST_PARTS_LIMIT',
  'FST_FILES_LIMIT',
  'FST_FIELDS_LIMIT',
]);

/**
 * Streams one file part to a private temp file, counting bytes as they pass.
 * Past the limit the copy stops at once and the temp file is removed: a file
 * over the limit is reported, not thrown, and is never held in memory.
 */
async function spoolFile(
  part: MultipartFile,
  maxInputBytes: number,
  temp: Pick<TempStorageService, 'create'>,
): Promise<UploadedFile> {
  let workspace: Workspace;
  try {
    workspace = await temp.create();
  } catch {
    part.file.resume();
    throw toHttpException('temp_unavailable');
  }
  const counter = new ByteLimit(maxInputBytes, 'input_too_large');
  let truncated = false;
  try {
    await pipeline(
      part.file,
      counter,
      createWriteStream(workspace.inputPath, { flags: 'wx', mode: 0o600 }),
    );
  } catch (error) {
    if (
      !(error instanceof ByteLimitError) &&
      (error as { code?: string }).code !== 'FST_REQ_FILE_TOO_LARGE'
    ) {
      await workspace.dispose();
      // A file-system failure is the server's problem; the rest is a bad upload.
      if (classifyInputError(error) === 'temp_unavailable') {
        throw toHttpException('temp_unavailable');
      }
      throw error;
    }
    truncated = true;
  }
  truncated ||= part.file.truncated === true;
  if (truncated) await workspace.dispose();
  return {
    filename: part.filename,
    mimetype: part.mimetype,
    size: counter.bytes,
    truncated,
    open: () => createReadStream(workspace.inputPath),
    dispose: () => workspace.dispose(),
  };
}

/**
 * Reads the whole multipart body, so the text fields and `file` work in any
 * order. The file is streamed to a private temp file (never buffered in memory),
 * stopping at the input limit, and handed to the pipeline afterwards; the caller
 * must `dispose()` it. The per-request limits replace the global ones (no text
 * fields, 5 MiB), which belong to the photo upload.
 */
export async function readUpload(
  request: FastifyRequest,
  maxInputBytes: number,
  allowedFields: readonly string[],
  temp: Pick<TempStorageService, 'create'>,
  fieldSize = 256,
): Promise<Upload> {
  if (!request.isMultipart()) {
    throw unsupportedMediaType('Content-Type must be multipart/form-data');
  }
  const parts = request.parts({
    limits: {
      // One byte more than the limit, so that "too large" is seen as such.
      fileSize: maxInputBytes + 1,
      files: FILE_LIMIT,
      fields: FIELD_LIMIT,
      fieldSize,
      parts: PART_LIMIT,
    },
  });
  const fields: Record<string, string> = {};
  let file: UploadedFile | undefined;
  let violation = false;
  try {
    for (;;) {
      const next = await parts.next();
      if (next.done) break;
      const part = next.value;
      if (part.type === 'field') {
        if (
          !allowedFields.includes(part.fieldname) ||
          Object.hasOwn(fields, part.fieldname) ||
          typeof part.value !== 'string' ||
          part.valueTruncated
        ) {
          violation = true;
        } else {
          fields[part.fieldname] = part.value;
        }
        continue;
      }
      if (part.fieldname !== 'file' || file) {
        part.file.resume();
        violation = true;
        continue;
      }
      file = await spoolFile(part, maxInputBytes, temp);
      // Nothing else matters for an oversized file: stop reading it.
      if (file.truncated) break;
    }
  } catch (error) {
    if (error instanceof HttpException) {
      await file?.dispose();
      throw error;
    }
    if (!LIMIT_CODES.has((error as { code?: string }).code ?? '')) {
      await file?.dispose();
      throw invalidRequest('Malformed multipart body');
    }
    violation = true;
  }
  if (!file) throw invalidRequest('The file field is missing');
  return { fields, file, violation };
}
