/**
 * CAD Capability Contract v1 — Version and Compatibility Rules.
 *
 * Compatibility is a promise, not a convention. Once a version ships,
 * breaking changes require a new version; the old one stays served and
 * carries a dated deprecation notice before removal.
 */

/** Current contract version. */
export const CAD_CONTRACT_VERSION = 'v1' as const;

export type CadContractVersion = typeof CAD_CONTRACT_VERSION;

/** HTTP prefix every v1 route is mounted under. */
export const CAD_CONTRACT_PREFIX = '/api/cad/v1' as const;

/** Header a caller may send to pin the version it was written against. */
export const CAD_CONTRACT_VERSION_HEADER = 'x-cad-contract-version' as const;

/** Minimum support window for a deprecated version, in months. */
export const CAD_DEPRECATION_WINDOW_MONTHS = 12;

/** What a version bump is allowed to change. */
export type VersionChangeClass =
  /** New optional field, new error code, new capability. Same version. */
  | 'additive'
  /** Removed field, changed semantics, tightened validation. New major version. */
  | 'breaking'
  /** Documentation or message text only. Same version. */
  | 'editorial';

/** Route table for v1. The gateway mounts exactly these and nothing else. */
export const CAD_V1_ROUTES = {
  capabilities: '/capabilities',
  generate: '/generate',
  edit: '/edit',
  job: '/jobs/:jobId',
  jobCancel: '/jobs/:jobId/cancel',
  artifact: '/artifacts/:sha256',
  health: '/health',
} as const;

export type CadV1Route = (typeof CAD_V1_ROUTES)[keyof typeof CAD_V1_ROUTES];

/**
 * Resolves the contract version a request targets.
 * Absent header defaults to the current version.
 */
export function resolveRequestVersion(
  header: string | string[] | undefined,
): CadContractVersion | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return CAD_CONTRACT_VERSION;
  return raw === CAD_CONTRACT_VERSION ? CAD_CONTRACT_VERSION : null;
}
