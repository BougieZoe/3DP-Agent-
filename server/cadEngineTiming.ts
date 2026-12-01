/**
 * Engine wall-clock timing — operational instrumentation, not part of the
 * capability contract.
 *
 * The contract advertises `limits.cpuSeconds`, and the gateway derives its
 * engine deadline from it (`engineDeadlineMs`). Whether that advertised budget
 * is realistic for actual jobs is an empirical question, not a design one, so
 * every engine invocation is recorded here and can be inspected through
 * `GET /ops/engine-timings`.
 *
 * Deliberately narrow: this module owns no execution logic and cannot fail a
 * job. A timing record is observation only. Keeping it out of the contract also
 * keeps it deletable — drops matter only for diagnostics.
 */

/** How many recent durations per capability are kept for percentile estimates. */
const SAMPLE_CAPACITY = 50;

export type EngineOutcome = 'ok' | 'failed';

export interface EngineRunSample {
  capabilityId: string;
  /** Wall-clock duration of the engine call itself, in milliseconds. */
  durationMs: number;
  /** Deadline that was in force for this call, in milliseconds. */
  budgetMs: number;
  outcome: EngineOutcome;
  /** True when the call was aborted or already consumed its whole budget. */
  timedOut: boolean;
}

interface CapabilityTiming {
  runs: number;
  ok: number;
  failed: number;
  timedOut: number;
  totalMs: number;
  maxMs: number;
  /** Most recent durations, oldest first, capped at SAMPLE_CAPACITY. */
  samples: number[];
  /** Last observed deadline; budgets can change with the descriptor. */
  budgetMs: number;
}

export interface CapabilityTimingSnapshot {
  capabilityId: string;
  runs: number;
  ok: number;
  failed: number;
  timedOut: number;
  /** Fraction of runs that hit the deadline, 0..1, rounded to 4 decimals. */
  timeoutRate: number;
  budgetMs: number;
  totalMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface EngineTimingSnapshot {
  /** True when no engine call has been observed since process start or reset. */
  empty: boolean;
  totalRuns: number;
  totalTimedOut: number;
  capabilities: CapabilityTimingSnapshot[];
}

const timings = new Map<string, CapabilityTiming>();

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Nearest-rank percentile over an ascending-sorted copy of the samples. */
function percentile(sortedAsc: readonly number[], fraction: number): number {
  if (sortedAsc.length === 0) return 0;
  const rank = Math.ceil(fraction * sortedAsc.length);
  const index = Math.min(sortedAsc.length - 1, Math.max(0, rank - 1));
  return sortedAsc[index];
}

export function recordEngineRun(sample: EngineRunSample): void {
  const existing = timings.get(sample.capabilityId);
  const entry: CapabilityTiming = existing ?? {
    runs: 0,
    ok: 0,
    failed: 0,
    timedOut: 0,
    totalMs: 0,
    maxMs: 0,
    samples: [],
    budgetMs: sample.budgetMs,
  };

  entry.runs += 1;
  if (sample.outcome === 'ok') entry.ok += 1;
  else entry.failed += 1;
  if (sample.timedOut) entry.timedOut += 1;
  entry.totalMs += sample.durationMs;
  entry.maxMs = Math.max(entry.maxMs, sample.durationMs);
  entry.budgetMs = sample.budgetMs;

  entry.samples.push(sample.durationMs);
  if (entry.samples.length > SAMPLE_CAPACITY) {
    entry.samples.splice(0, entry.samples.length - SAMPLE_CAPACITY);
  }

  timings.set(sample.capabilityId, entry);
}

export function describeEngineTimings(): EngineTimingSnapshot {
  const capabilities = [...timings.entries()]
    .map(([capabilityId, entry]): CapabilityTimingSnapshot => {
      const sorted = [...entry.samples].sort((a, b) => a - b);
      return {
        capabilityId,
        runs: entry.runs,
        ok: entry.ok,
        failed: entry.failed,
        timedOut: entry.timedOut,
        timeoutRate: entry.runs === 0 ? 0 : round(entry.timedOut / entry.runs, 4),
        budgetMs: entry.budgetMs,
        totalMs: entry.totalMs,
        avgMs: entry.runs === 0 ? 0 : round(entry.totalMs / entry.runs, 1),
        p50Ms: percentile(sorted, 0.5),
        p95Ms: percentile(sorted, 0.95),
        maxMs: entry.maxMs,
      };
    })
    .sort((a, b) => a.capabilityId.localeCompare(b.capabilityId));

  return {
    empty: capabilities.length === 0,
    totalRuns: capabilities.reduce((sum, c) => sum + c.runs, 0),
    totalTimedOut: capabilities.reduce((sum, c) => sum + c.timedOut, 0),
    capabilities,
  };
}

export function resetEngineTimings(): void {
  timings.clear();
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * Runs one engine call and records its wall-clock duration.
 *
 * The wrapper never swallows or rewrites the error: callers keep their existing
 * failure semantics. When the call consumed its whole budget without returning
 * promptly, it is counted as a timeout so the `cpuSeconds` decision has evidence.
 */
export async function timedEngineCall<T>(
  capabilityId: string,
  budgetMs: number,
  run: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await run();
    const durationMs = Date.now() - startedAt;
    recordEngineRun({ capabilityId, durationMs, budgetMs, outcome: 'ok', timedOut: false });
    console.log(`[cad] engine ${capabilityId} ok ${durationMs}ms budget=${budgetMs}ms`);
    return result;
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const timedOut = isAbort(error) || durationMs >= budgetMs;
    recordEngineRun({
      capabilityId, durationMs, budgetMs, outcome: 'failed', timedOut,
    });
    console.log(
      `[cad] engine ${capabilityId} failed ${durationMs}ms budget=${budgetMs}ms`
        + `${timedOut ? ' (deadline)' : ''}`,
    );
    throw error;
  }
}
