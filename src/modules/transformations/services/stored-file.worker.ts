import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { performance } from 'perf_hooks';
import { DataSource } from 'typeorm';

import { ConfigService } from '@/core/config/config.service';

import { ObjectNotFoundError, StoragePermanentError } from './object-storage';
import { StagingStore } from './staging-store';
import { StoredFileCleaner } from './stored-file-cleaner';
import { TransformationAuditService } from './transformation-audit.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LEASE_MS = 60 * 1000;
/** Upper bound of batches per cleanup run, so one run cannot hold the worker forever. */
const MAX_BATCHES_PER_RUN = 100;

interface PendingRow {
  id: string;
  userId: string;
  key: string;
  outputSize: string | null;
  completedAt: Date;
  /** Our lease on the row; completion only succeeds while it is unchanged. */
  leaseUntil: Date;
}

/**
 * Rows of a raw query. TypeORM answers `UPDATE ... RETURNING` with
 * `[rows, affectedCount]` and `SELECT` with the rows themselves.
 */
function rowsOf<T = unknown>(raw: unknown): T[] {
  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    Array.isArray(raw[0]) &&
    typeof raw[1] === 'number'
  ) {
    return raw[0] as T[];
  }
  return raw as T[];
}

interface ExpiredRow {
  id: string;
  userId: string;
  key: string;
  outputSize: string | null;
}

export interface UploadRunResult {
  uploaded: number;
  failed: number;
  /** Left `pending` for the next run (storage unavailable). */
  retried: number;
}

export interface ExpiryRunResult {
  deleted: number;
  /** Kept for the next run because the stored file could not be deleted. */
  skipped: number;
}

/**
 * Background work for saved results, polled from the database so it survives
 * restarts and works on several instances.
 *
 * Upload: every `pending` row is promoted from the shared staging area
 * (`pending/<key>` in the object store) to its permanent key. Rows are claimed
 * with `FOR UPDATE SKIP LOCKED` and a lease (`lease_until`), so several
 * instances never work on the same row at once; an expired lease lets another
 * instance take over. The promotion is idempotent (same key, same bytes), and
 * the status change is conditional on the row still being `pending` with the
 * lease we took, so a stale worker cannot overwrite the new owner's result.
 * Success makes the row `available` for the retention period and removes the
 * staged copy. A missing staged copy, a permanent refusal or a copy pending
 * longer than `TRANSFORM_UPLOAD_MAX_AGE_MS` makes it `error` with a safe code;
 * a temporary storage failure gives the lease back and leaves it `pending`
 * for the next run.
 *
 * Retention: `available` rows past `stored_file_until` lose their file first
 * (`not_found` counts as done), then their storage fields are cleared. When the
 * storage is unavailable the row keeps its key, so the next run retries.
 */
@Injectable()
export class StoredFileWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StoredFileWorker.name);
  private timers: NodeJS.Timeout[] = [];
  private running = { upload: false, cleanup: false };

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly staging: StagingStore,
    private readonly cleaner: StoredFileCleaner,
    private readonly audit: TransformationAuditService,
  ) {}

  onModuleInit(): void {
    if (
      String(this.config.get('TRANSFORM_UPLOAD_WORKER_ENABLED')) !== 'false'
    ) {
      this.schedule(
        'upload',
        () => this.uploadPending(),
        Number(this.config.get('TRANSFORM_UPLOAD_INTERVAL_MS')),
      );
    }
    if (
      String(this.config.get('TRANSFORM_STORED_FILE_CLEANUP_ENABLED')) !==
      'false'
    ) {
      this.schedule(
        'cleanup',
        () => this.cleanupExpired(),
        Number(this.config.get('TRANSFORM_STORED_FILE_CLEANUP_INTERVAL_MS')),
      );
    }
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }

  private schedule(
    name: 'upload' | 'cleanup',
    work: () => Promise<unknown>,
    intervalMs: number,
  ): void {
    const timer = setInterval(() => void this.guarded(name, work), intervalMs);
    timer.unref();
    this.timers.push(timer);
  }

  private async guarded(
    name: 'upload' | 'cleanup',
    work: () => Promise<unknown>,
  ): Promise<void> {
    if (this.running[name]) return;
    this.running[name] = true;
    try {
      await work();
    } catch {
      // Only a code: a database error message may hold SQL or values.
      this.logger.error({
        event: `transformation.stored_file.${name}_run_failed`,
        category: 'storage',
      });
    } finally {
      this.running[name] = false;
    }
  }

  /**
   * One pass: claims a batch of `pending` rows (oldest first) and uploads them.
   * A claim is atomic across instances: `FOR UPDATE SKIP LOCKED` hands every
   * row to one worker only, and `lease_until` keeps it that way while the
   * upload runs. A row whose lease expired (its worker died or stalled) is
   * eligible again.
   */
  async uploadPending(now = new Date()): Promise<UploadRunResult> {
    const maxAge = Number(this.config.get('TRANSFORM_UPLOAD_MAX_AGE_MS'));
    const rows = await this.claimPending();

    const total: UploadRunResult = { uploaded: 0, failed: 0, retried: 0 };
    for (const row of rows) {
      const outcome = await this.uploadOne(row, now, maxAge);
      if (outcome === 'uploaded') total.uploaded += 1;
      else if (outcome === 'failed') total.failed += 1;
      else total.retried += 1;
    }
    return total;
  }

  /**
   * Leases up to one batch of eligible rows in a single statement (so the
   * row locks and the lease write commit together). The lease end is cut to
   * milliseconds: it is the fencing token that completion must still match.
   */
  private async claimPending(): Promise<PendingRow[]> {
    const batch = Number(this.config.get('TRANSFORM_UPLOAD_BATCH_SIZE'));
    const leaseMs =
      Number(this.config.get('TRANSFORM_UPLOAD_LEASE_MS')) || DEFAULT_LEASE_MS;
    const raw: unknown = await this.dataSource.query(
      `UPDATE transformations
          SET lease_until = date_trunc('milliseconds', now() + ($2::int * interval '1 millisecond'))
        WHERE id IN (
              SELECT id
                FROM transformations
               WHERE storage_status = 'pending'
                 AND (lease_until IS NULL OR lease_until <= now())
               ORDER BY completed_at ASC, id ASC
               LIMIT $1
                 FOR UPDATE SKIP LOCKED)
    RETURNING id, user_id AS "userId", stored_file_key AS "key",
              output_size AS "outputSize", completed_at AS "completedAt",
              lease_until AS "leaseUntil"`,
      [batch, leaseMs],
    );
    // UPDATE ... RETURNING does not keep the order of the sub-select.
    return rowsOf<PendingRow>(raw).sort(
      (x, y) =>
        new Date(x.completedAt).getTime() - new Date(y.completedAt).getTime() ||
        x.id.localeCompare(y.id),
    );
  }

  private async uploadOne(
    row: PendingRow,
    now: Date,
    maxAgeMs: number,
  ): Promise<'uploaded' | 'failed' | 'retried'> {
    const started = performance.now();
    const size = row.outputSize === null ? undefined : Number(row.outputSize);
    const done = (
      outcome: 'success' | 'error' | 'unavailable',
      errorCode?: string,
    ): void =>
      this.audit.storage(
        outcome === 'success' ? 'log' : outcome === 'error' ? 'error' : 'warn',
        'transformation.stored_file.save',
        {
          userId: row.userId,
          transformationId: row.id,
          action: 'save',
          ...(size === undefined ? {} : { size }),
          outcome,
          ...(errorCode ? { errorCode } : {}),
          durationMs: Math.round(performance.now() - started),
        },
      );

    const fail = async (code: string): Promise<'failed' | 'retried'> => {
      // Only the current lease holder ends the row; a stale worker backs off.
      if (!(await this.markError(row, code))) return 'retried';
      await this.staging.remove(row.key);
      done('error', code);
      return 'failed';
    };

    if (now.getTime() - new Date(row.completedAt).getTime() > maxAgeMs) {
      return fail('upload_timeout');
    }

    try {
      // Staged copy -> permanent key, inside the shared store. Idempotent: a
      // retry after a lease takeover finds the object already promoted.
      await this.staging.promote(row.key);
    } catch (error) {
      if (error instanceof ObjectNotFoundError) return fail('staging_missing');
      if (error instanceof StoragePermanentError) return fail(error.code);
      await this.release(row);
      done('unavailable', 'storage_unavailable');
      return 'retried';
    }

    const days = Number(
      this.config.get('TRANSFORM_STORED_FILE_RETENTION_DAYS'),
    );
    const until = new Date(now.getTime() + days * DAY_MS);
    const updated = rowsOf(
      await this.dataSource.query(
        `UPDATE transformations
            SET storage_status = 'available', stored_file_until = $2,
                lease_until = NULL
          WHERE id = $1 AND storage_status = 'pending' AND lease_until = $3
      RETURNING id`,
        [row.id, until, row.leaseUntil],
      ),
    );
    // No row: the lease expired and another instance took over (or the row was
    // deleted). That worker finishes it and removes the staged copy.
    if (updated.length === 0) return 'retried';
    await this.staging.remove(row.key);
    done('success');
    return 'uploaded';
  }

  /** `pending` -> `error` while the lease is still ours; false otherwise. */
  private async markError(row: PendingRow, code: string): Promise<boolean> {
    const rows = rowsOf(
      await this.dataSource.query(
        `UPDATE transformations
            SET storage_status = 'error', storage_error_code = $2,
                lease_until = NULL
          WHERE id = $1 AND storage_status = 'pending' AND lease_until = $3
      RETURNING id`,
        [row.id, code, row.leaseUntil],
      ),
    );
    return rows.length > 0;
  }

  /** Gives the lease back after a temporary failure so the next run retries at once. */
  private async release(row: PendingRow): Promise<void> {
    await this.dataSource.query(
      `UPDATE transformations SET lease_until = NULL
        WHERE id = $1 AND storage_status = 'pending' AND lease_until = $2`,
      [row.id, row.leaseUntil],
    );
  }

  /** Deletes expired stored files, batch by batch. */
  async cleanupExpired(now = new Date()): Promise<ExpiryRunResult> {
    const batchSize = Number(
      this.config.get('TRANSFORM_STORED_FILE_CLEANUP_BATCH_SIZE'),
    );
    const total: ExpiryRunResult = { deleted: 0, skipped: 0 };

    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
      const rows: ExpiredRow[] = await this.dataSource.query(
        `SELECT id, user_id AS "userId", stored_file_key AS "key",
                output_size AS "outputSize"
           FROM transformations
          WHERE storage_status = 'available' AND stored_file_until < $1
          ORDER BY stored_file_until ASC, id ASC
          LIMIT $2`,
        [now, batchSize],
      );
      if (rows.length === 0) break;

      let removed = 0;
      for (const row of rows) {
        if (await this.expire(row)) removed += 1;
        else total.skipped += 1;
      }
      total.deleted += removed;
      // Nothing removed: the same rows would come back; leave them for the next run.
      if (removed === 0 || rows.length < batchSize) break;
    }
    return total;
  }

  private async expire(row: ExpiredRow): Promise<boolean> {
    const started = performance.now();
    const audit = (
      outcome: 'success' | 'unavailable',
      level: 'log' | 'warn',
    ): void =>
      this.audit.storage(level, 'transformation.stored_file.delete', {
        userId: row.userId,
        transformationId: row.id,
        action: 'delete',
        ...(row.outputSize === null ? {} : { size: Number(row.outputSize) }),
        outcome,
        durationMs: Math.round(performance.now() - started),
      });

    // Storage first: when it fails the key stays in the row for the next run.
    if ((await this.cleaner.remove(row.key)) === 'unavailable') {
      audit('unavailable', 'warn');
      return false;
    }
    await this.dataSource.query(
      `UPDATE transformations
          SET storage_status = 'not_requested', stored_file_key = NULL,
              stored_file_until = NULL, storage_error_code = NULL
        WHERE id = $1 AND storage_status = 'available' AND stored_file_key = $2`,
      [row.id, row.key],
    );
    audit('success', 'log');
    return true;
  }
}
