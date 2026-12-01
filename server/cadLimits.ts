/**
 * CAD Capability Contract v1 — limit enforcement.
 *
 * The registry advertises a `limits` budget on every descriptor. Advertising a
 * budget the executor never spends against is a promise the caller only learns
 * was empty after the engine has already consumed the CPU. This module turns
 * each advertised ceiling into an actual check at the three points a request
 * can exceed it:
 *
 *   - inbound  → `inputBytes`, measured on the engine body before a job exists
 *   - wall clock → `cpuSeconds`, used as the engine-call deadline
 *   - outbound → `outputBytes`, summed over the artifacts a job tries to hand back
 *
 * `memoryMiB` is intentionally absent: memory is capped by the sandbox that
 * hosts the engine, and `cadRegistry.CAD_LIMITS` mirrors `cadSandbox`'s
 * constants so discovery and enforcement cannot drift. Re-checking it here
 * would only create a second, unreachable source of truth.
 */

import type { ArtifactRef, CapabilityLimits } from '../shared/domain/cad/v1';

/**
 * Raised when a request or its outputs exceed the advertised budget.
 *
 * Carries `cadErrorCode` so the job store can fail the record with
 * `RESOURCE_LIMIT_EXCEEDED` instead of collapsing it into a generic engine
 * failure. Duck-typed rather than imported by the store, so `cadJobs` keeps no
 * dependency on this module.
 */
export class CadLimitError extends Error {
  readonly cadErrorCode = 'RESOURCE_LIMIT_EXCEEDED' as const;
  readonly details: Record<string, unknown>;

  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'CadLimitError';
    this.details = details;
  }
}

/**
 * Size of the engine body as it will be forwarded.
 *
 * The router parses JSON before this runs, so the measurement is taken on the
 * re-serialized body: it can differ from the wire bytes by whitespace but never
 * undercounts the payload the engine will actually receive. The router-level
 * `express.json({ limit })` remains the hard guard against a body too large to
 * parse at all.
 */
export function measureInputBytes(body: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(body ?? {}), 'utf8');
  } catch {
    // Unserializable input cannot be forwarded, and must not be waved through.
    return Number.POSITIVE_INFINITY;
  }
}

/** Returns a violation when the engine body exceeds the declared input budget. */
export function checkInputSize(
  limits: CapabilityLimits,
  bytes: number,
): CadLimitError | null {
  if (bytes <= limits.inputBytes) return null;
  return new CadLimitError(
    `input is ${bytes} bytes, over the ${limits.inputBytes}-byte budget for this capability`,
    { limit: 'inputBytes', allowed: limits.inputBytes, actual: bytes },
  );
}

/**
 * Deadline for a single engine call, derived from the declared CPU budget.
 *
 * `cpuSeconds` is a CPU-time budget while the deadline below is wall clock.
 * Using one as the other is the conservative direction: a wall-clock deadline
 * that expires before the CPU budget can be exhausted stops the call, so the
 * engine can never run longer than the descriptor advertises.
 */
export function engineDeadlineMs(limits: CapabilityLimits): number {
  return Math.max(1_000, Math.round(limits.cpuSeconds * 1_000));
}

/** Total payload a job is trying to hand back. */
export function totalOutputBytes(outputs: readonly ArtifactRef[]): number {
  return outputs.reduce(
    (sum, ref) => sum + (Number.isFinite(ref.sizeBytes) ? ref.sizeBytes : 0),
    0,
  );
}

/** Returns a violation when the produced artifacts exceed the declared budget. */
export function checkOutputSize(
  limits: CapabilityLimits,
  outputs: readonly ArtifactRef[],
): CadLimitError | null {
  const bytes = totalOutputBytes(outputs);
  if (bytes <= limits.outputBytes) return null;
  return new CadLimitError(
    `output is ${bytes} bytes, over the ${limits.outputBytes}-byte budget for this capability`,
    { limit: 'outputBytes', allowed: limits.outputBytes, actual: bytes },
  );
}

/** Budget fields echoed to a caller so a rejection is actionable. */
export function describeBudget(limits: CapabilityLimits): Record<string, number> {
  return {
    inputBytes: limits.inputBytes,
    outputBytes: limits.outputBytes,
    cpuSeconds: limits.cpuSeconds,
    memoryMiB: limits.memoryMiB,
  };
}
