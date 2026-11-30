/**
 * CAD Capability Contract v1 — Error Codes.
 *
 * Errors are a stable part of the contract. A caller written against v1
 * must be able to branch on `code` without parsing prose.
 * Adding a code is additive; changing the meaning of an existing code is v2.
 */

export const CAD_ERROR_CODES = [
  /** Request failed schema validation. Not retryable. */
  'INVALID_REQUEST',
  /** The referenced contract version is not implemented. Not retryable. */
  'UNSUPPORTED_CONTRACT_VERSION',
  /** The requested engine is not installed or not healthy. Not retryable as-is. */
  'ENGINE_NOT_AVAILABLE',
  /** The engine exceeded its wall-clock budget. Retryable with smaller input. */
  'ENGINE_TIMEOUT',
  /** The engine crashed. Retryable. */
  'ENGINE_FAILED',
  /** Static safety scan rejected the submitted source. Not retryable. */
  'SANDBOX_VIOLATION',
  /** A resource ceiling (memory, cpu, output size) was hit. Not retryable as-is. */
  'RESOURCE_LIMIT_EXCEEDED',
  /** Caller exceeded its request quota. Retryable after backoff. */
  'QUOTA_EXCEEDED',
  /** Job id is unknown or has been evicted. Not retryable. */
  'JOB_NOT_FOUND',
  /** Job exists but is not in a terminal state. Retryable after polling. */
  'JOB_NOT_TERMINAL',
  /** Artifact was produced but is no longer retrievable. Not retryable. */
  'ARTIFACT_GONE',
  /** Payload integrity check failed. Retryable once, then treat as failed. */
  'ARTIFACT_CHECKSUM_MISMATCH',
  /** Caller asked for a transition the state machine forbids. Not retryable. */
  'ILLEGAL_JOB_TRANSITION',
  /** Unclassified failure. Treated as retryable=false by default. */
  'INTERNAL_ERROR',
] as const;

export type CadErrorCode = (typeof CAD_ERROR_CODES)[number];

/** Codes for which a well-behaved caller may retry the same request. */
export const RETRYABLE_ERROR_CODES: readonly CadErrorCode[] = [
  'ENGINE_TIMEOUT',
  'ENGINE_FAILED',
  'QUOTA_EXCEEDED',
  'JOB_NOT_TERMINAL',
  'ARTIFACT_CHECKSUM_MISMATCH',
];

export interface CadErrorBody {
  code: CadErrorCode;
  /** Short operator-facing message. Never parsed by machines. */
  message: string;
  /** True when the same request may be replayed unchanged. */
  retryable: boolean;
  /** Optional structured detail, e.g. which sandbox rule fired. */
  details?: Record<string, unknown>;
}

export function isRetryable(code: CadErrorCode): boolean {
  return RETRYABLE_ERROR_CODES.includes(code);
}

export function makeCadError(
  code: CadErrorCode,
  message: string,
  details?: Record<string, unknown>,
): CadErrorBody {
  return { code, message, retryable: isRetryable(code), details };
}
