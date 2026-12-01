/**
 * CAD Job Store — in-process job lifecycle for contract v1.
 *
 * Scope of this implementation:
 *   - single instance, single process, in-memory
 *   - monotonic progress, legal transitions enforced
 *   - terminal states are final; retention eviction marks `expired`
 *
 * Durability across restarts is out of scope for v1 and tracked in
 * docs/architecture/CAD_CAPABILITY_CONTRACT_V1.md §9.
 */

import { randomUUID } from 'node:crypto';
import type {
  ArtifactRef,
  EngineIdentity,
  JobAccepted,
  JobProgress,
  JobRecord,
  JobState,
} from '../shared/domain/cad/v1';
import {
  CAD_ERROR_CODES,
  applyProgress,
  canTransition,
  isTerminal,
  makeCadError,
} from '../shared/domain/cad/v1';
import type { CadErrorCode } from '../shared/domain/cad/v1';

/** Default retention for a finished job before its outputs are dropped. */
const DEFAULT_RETENTION_MS = 30 * 60 * 1000;
const POLL_HINT_MS = 1_500;
const MAX_RETAINED_JOBS = 200;

export interface JobExecutionResult {
  outputs: ArtifactRef[];
  engine: EngineIdentity;
  /** Optional generation document, passed through to `JobRecord.document`. */
  document?: Record<string, unknown>;
}

export type JobExecutor = (
  record: JobRecord,
  report: (progress: Omit<JobProgress, 'updatedAt'>) => void,
) => Promise<JobExecutionResult>;

export interface SubmitOptions {
  capabilityId: string;
  engineName: string;
  /** Recorded engine version. Use the probed version, never a placeholder. */
  engineVersion: string;
  engineLicense: string;
  invocation: EngineIdentity['invocation'];
  idempotencyKey?: string;
  input: unknown;
  executor: JobExecutor;
}

const jobs = new Map<string, JobRecord>();
const idempotency = new Map<string, string>();
/** Cancellation flags; checked by executors that support cooperative cancel. */
const cancelRequested = new Set<string>();

function nowIso(): string {
  return new Date().toISOString();
}

function evictIfNeeded(): void {
  if (jobs.size <= MAX_RETAINED_JOBS) return;
  const ordered = [...jobs.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const overflow = ordered.length - MAX_RETAINED_JOBS;
  for (const record of ordered.slice(0, overflow)) {
    if (isTerminal(record.state)) {
      jobs.delete(record.id);
      if (record.idempotencyKey) idempotency.delete(record.idempotencyKey);
    }
  }
}

/** Rejects a transition the state machine forbids. */
function transition(record: JobRecord, to: JobState): JobRecord {
  if (record.state === to) return record;
  if (!canTransition(record.state, to)) {
    throw new Error(
      `illegal job transition ${record.state} -> ${to} for ${record.id}`,
    );
  }
  const next: JobRecord = { ...record, state: to, updatedAt: nowIso() };
  jobs.set(next.id, next);
  return next;
}

/**
 * Accepts a job and starts execution in the background.
 * Returns immediately; callers poll via `getJob`.
 */
export function submitJob(options: SubmitOptions): JobAccepted {
  if (options.idempotencyKey) {
    const existingId = idempotency.get(options.idempotencyKey);
    const existing = existingId ? jobs.get(existingId) : undefined;
    if (existing) {
      return {
        jobId: existing.id,
        state: existing.state,
        pollAfterMs: POLL_HINT_MS,
        createdAt: existing.createdAt,
      };
    }
  }

  const id = randomUUID();
  const timestamp = nowIso();
  const record: JobRecord = {
    id,
    capabilityId: options.capabilityId,
    contractVersion: 'v1',
    state: 'queued',
    progress: { stage: 'accepted', percent: 0, updatedAt: timestamp },
    engine: {
      name: options.engineName,
      version: options.engineVersion,
      license: options.engineLicense,
      invocation: options.invocation,
    },
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    outputs: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    expiresAt: new Date(Date.now() + DEFAULT_RETENTION_MS).toISOString(),
  };

  jobs.set(id, record);
  if (options.idempotencyKey) idempotency.set(options.idempotencyKey, id);
  evictIfNeeded();

  const report = (progress: Omit<JobProgress, 'updatedAt'>): void => {
    const current = jobs.get(id);
    if (!current || isTerminal(current.state)) return;
    if (cancelRequested.has(id)) return;
    jobs.set(
      id,
      applyProgress(current, { ...progress, updatedAt: nowIso() }),
    );
  };

  void (async () => {
    try {
      if (cancelRequested.has(id)) {
        transition(jobs.get(id)!, 'cancelled');
        return;
      }
      transition(jobs.get(id)!, 'running');
      jobs.get(id)!.progress = {
        stage: 'running',
        percent: 5,
        updatedAt: nowIso(),
      };
      const result = await options.executor(jobs.get(id)!, report);
      const latest = jobs.get(id);
      if (!latest) return;
      if (cancelRequested.has(id)) {
        jobs.set(id, {
          ...latest,
          state: 'cancelled',
          outputs: [],
          updatedAt: nowIso(),
        });
        return;
      }
      jobs.set(id, {
        ...latest,
        state: 'succeeded',
        progress: {
          stage: 'completed',
          percent: 100,
          message: `${result.outputs.length} artifact(s)`,
          updatedAt: nowIso(),
        },
        engine: result.engine,
        outputs: result.outputs,
        ...(result.document ? { document: result.document } : {}),
        updatedAt: nowIso(),
      });
    } catch (err) {
      const latest = jobs.get(id);
      if (!latest) return;
      jobs.set(id, {
        ...latest,
        state: 'failed',
        error: makeCadError(
          contractCodeOf(err),
          err instanceof Error ? err.message : String(err),
          detailsOf(err),
        ),
        updatedAt: nowIso(),
      });
    } finally {
      cancelRequested.delete(id);
    }
  })();

  return { jobId: id, state: 'queued', pollAfterMs: POLL_HINT_MS, createdAt: timestamp };
}

/** Reads a job, applying retention expiry on the way out. */
export function getJob(jobId: string): JobRecord | null {
  const record = jobs.get(jobId);
  if (!record) return null;
  if (
    isTerminal(record.state) &&
    record.state !== 'expired' &&
    Date.parse(record.expiresAt) < Date.now()
  ) {
    const expired: JobRecord = {
      ...record,
      state: 'expired',
      outputs: [],
      updatedAt: nowIso(),
    };
    jobs.set(jobId, expired);
    return expired;
  }
  return record;
}

/**
 * Contract code an executor attached to its own failure.
 *
 * An executor that fails for a contract reason (a budget overrun, a sandbox
 * violation) attaches `cadErrorCode` to the thrown error; anything else is an
 * engine failure. The value is checked against the published list so a typo can
 * never leak an unknown code onto the wire.
 */
function contractCodeOf(err: unknown): CadErrorCode {
  const raw = (err as { cadErrorCode?: unknown } | null)?.cadErrorCode;
  return typeof raw === 'string' && (CAD_ERROR_CODES as readonly string[]).includes(raw)
    ? (raw as CadErrorCode)
    : 'ENGINE_FAILED';
}

/** Structured details carried by a contract failure, if any. */
function detailsOf(err: unknown): Record<string, unknown> | undefined {
  const raw = (err as { details?: unknown } | null)?.details;
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
}

/**
 * Requests cancellation. Cooperative: an executor already in flight finishes
 * its work, but the record is marked cancelled and outputs are dropped.
 */
export function cancelJob(jobId: string): JobRecord | null {
  const record = jobs.get(jobId);
  if (!record) return null;
  if (isTerminal(record.state)) return record;
  cancelRequested.add(jobId);
  const next: JobRecord = { ...record, state: 'cancelled', updatedAt: nowIso() };
  jobs.set(jobId, next);
  return next;
}

/** Resolves an artifact by content address across all retained jobs. */
export function findArtifact(sha256: string): ArtifactRef | null {
  for (const record of jobs.values()) {
    if (!isTerminal(record.state)) continue;
    const hit = record.outputs.find((a) => a.sha256 === sha256);
    if (hit) return hit;
  }
  return null;
}

/** Test hook. */
export function resetJobs(): void {
  jobs.clear();
  idempotency.clear();
  cancelRequested.clear();
}
