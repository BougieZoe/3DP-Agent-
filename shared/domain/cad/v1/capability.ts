/**
 * CAD Capability Contract v1 — Capability Descriptor.
 *
 * A capability is discoverable and self-describing. Callers must be able to
 * enumerate what exists, what it costs, what it limits are, and whether the
 * backing engine is actually usable — without reading product documentation.
 */

import type { ArtifactFormat } from './artifact';

/** Declared resource ceilings. Mirrors what the executor enforces. */
export interface CapabilityLimits {
  /** Peak resident memory the executor will allow, in MiB. */
  memoryMiB: number;
  /** Wall-clock budget for a single execution, in seconds. */
  cpuSeconds: number;
  /** Total bytes of output the executor will persist. */
  outputBytes: number;
  /** Maximum accepted input payload, in bytes. */
  inputBytes: number;
}

/** Synchronous or asynchronous execution shape. */
export type CapabilityMode =
  /** Returns artifacts in the response body. Bounded by the request timeout. */
  | 'sync'
  /** Returns a JobAccepted and exposes polling. Required for long work. */
  | 'job';

/** Runtime availability as measured, not as documented. */
export type CapabilityAvailability =
  | { status: 'available'; checkedAt: string; engineVersion: string }
  | { status: 'unavailable'; checkedAt: string; reason: string };

export interface CapabilityDescriptor {
  /** Dotted, stable identifier, e.g. `cad.generate.step`. */
  id: string;
  /** Semantic version of this capability's behaviour. */
  version: string;
  /** Contract version this descriptor is expressed in. */
  contractVersion: 'v1';
  /** One-line statement of what the capability produces. */
  summary: string;
  mode: CapabilityMode;
  /** Artifact formats this capability can emit. */
  produces: ArtifactFormat[];
  /** Artifact formats this capability can consume as input. */
  consumes: ArtifactFormat[];
  limits: CapabilityLimits;
  /** Engine identity is reported per execution on the JobRecord. */
  engineName: string;
  /** Measured availability, refreshed by the registry. */
  availability: CapabilityAvailability;
  /** Contract versions this capability accepts. */
  supportedContractVersions: Array<'v1'>;
}

export function isUsable(descriptor: CapabilityDescriptor): boolean {
  return descriptor.availability.status === 'available';
}

/**
 * A descriptor claiming `available` without a measured engine version is
 * malformed. This guard exists so no surface can advertise a capability whose
 * engine was never actually probed.
 */
export function validateDescriptor(descriptor: CapabilityDescriptor): string | null {
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/.test(descriptor.id)) {
    return 'id must be dotted lowercase, e.g. cad.generate.step';
  }
  if (descriptor.availability.status === 'available' && !descriptor.availability.engineVersion) {
    return 'available descriptors must report the probed engineVersion';
  }
  if (descriptor.mode === 'job' && descriptor.limits.cpuSeconds <= 0) {
    return 'job-mode capabilities require a positive cpuSeconds budget';
  }
  if (descriptor.produces.length === 0) {
    return 'capability must declare at least one output format';
  }
  return null;
}
