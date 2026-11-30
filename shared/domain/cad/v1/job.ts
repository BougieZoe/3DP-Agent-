/**
 * CAD Capability Contract v1 — Long-Running Job.
 *
 * A job is the only mechanism in v1 for work that cannot finish inside a
 * single request/response cycle. Every job is addressable, pollable and
 * terminal-state-explicit.
 */

import type { ArtifactRef } from './artifact';
import type { CadErrorBody } from './error';

export const JOB_STATES = [
  /** Accepted and durable, not yet picked up by an executor. */
  'queued',
  /** Executor holds the job and is making progress. */
  'running',
  /** Terminal: outputs are complete and retrievable. */
  'succeeded',
  /** Terminal: no outputs. See `error`. */
  'failed',
  /** Terminal: cancelled by the caller before completion. */
  'cancelled',
  /** Terminal: retention window elapsed. Outputs are gone. */
  'expired',
] as const;

export type JobState = (typeof JOB_STATES)[number];

export const TERMINAL_JOB_STATES: readonly JobState[] = [
  'succeeded',
  'failed',
  'cancelled',
  'expired',
];

/** Legal forward transitions. Anything absent here is an illegal transition. */
export const JOB_TRANSITIONS: Readonly<Record<JobState, readonly JobState[]>> = {
  queued: ['running', 'cancelled', 'failed'],
  running: ['succeeded', 'failed', 'cancelled'],
  succeeded: ['expired'],
  failed: ['expired'],
  cancelled: ['expired'],
  expired: [],
};

export function isTerminal(state: JobState): boolean {
  return TERMINAL_JOB_STATES.includes(state);
}

export function canTransition(from: JobState, to: JobState): boolean {
  return JOB_TRANSITIONS[from].includes(to);
}

/** Visibility into what the executor is doing right now. */
export interface JobProgress {
  /** Stable stage identifier, e.g. `authoring`, `meshing`, `analyzing`. */
  stage: string;
  /** Monotonic 0..100. Must never decrease across updates. */
  percent: number;
  /** Human-readable detail. Never parsed by machines. */
  message?: string;
  /** ISO 8601 timestamp of this update. */
  updatedAt: string;
}

/** Identity of the engine that actually ran the job. */
export interface EngineIdentity {
  /** Stable engine id, e.g. `build123d`, `openscad`, `occt`. */
  name: string;
  /** Exact version reported by the engine at execution time. Required. */
  version: string;
  /** SPDX identifier of the engine license, recorded for audit. */
  license: string;
  /** How the engine was invoked. Governs license-boundary compliance. */
  invocation: 'in-process' | 'subprocess' | 'remote';
}

export interface JobRecord {
  id: string;
  /** Capability that produced this job, e.g. `cad.generate.step`. */
  capabilityId: string;
  /** Contract version the job was accepted under. */
  contractVersion: 'v1';
  state: JobState;
  progress: JobProgress;
  engine: EngineIdentity;
  /** Caller-supplied key. Repeat submissions with the same key return this job. */
  idempotencyKey?: string;
  /** Terminal outputs. Empty unless `state === 'succeeded'`. */
  outputs: ArtifactRef[];
  /**
   * Format-specific generation document, when the capability produces one.
   *
   * Additive in v1: the contract deliberately does not constrain the schema,
   * because every engine models its own document shape and mirroring them here
   * would turn each engine change into a contract change. Consumers that need
   * the document validate it against their own schema.
   */
  document?: Record<string, unknown>;
  /** Present when `state === 'failed'`. */
  error?: CadErrorBody;
  createdAt: string;
  updatedAt: string;
  /** Instant after which outputs are evicted and the job becomes `expired`. */
  expiresAt: string;
}

/** Returned by the submit endpoint before execution starts. */
export interface JobAccepted {
  jobId: string;
  state: JobState;
  /** Recommended poll interval in milliseconds. */
  pollAfterMs: number;
  createdAt: string;
}

/** Applies a progress update while preserving the monotonicity guarantee. */
export function applyProgress(record: JobRecord, next: JobProgress): JobRecord {
  const percent = Math.max(record.progress.percent, Math.min(100, next.percent));
  return { ...record, progress: { ...next, percent }, updatedAt: next.updatedAt };
}
