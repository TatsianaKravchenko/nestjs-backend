import { availableParallelism } from 'os';

/** Workers per pool: the configured size, else CPUs - 1 (the main thread keeps one), 1 to 4. */
export function poolSize(configured: unknown): number {
  const value = Number(configured);
  if (Number.isInteger(value) && value > 0) return value;
  return Math.min(4, Math.max(1, availableParallelism() - 1));
}
