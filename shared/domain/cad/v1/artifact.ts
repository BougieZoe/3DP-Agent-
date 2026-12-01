/**
 * CAD Capability Contract v1 — Artifact Reference.
 *
 * An ArtifactRef is the only way a capability may hand back a file.
 * The transport union is exhaustive and every member is explicit:
 * there is no implicit "the bytes are somewhere in the response body" case.
 *
 * Contract versioning: additive only. New transports require v2.
 */

/** Wire-level location of an artifact payload. */
export type ArtifactTransport =
  | {
      /**
       * Payload travels inline with the capability response.
       * `bytes` is REQUIRED so the caller never has to guess where the
       * payload lives. Base64 keeps the envelope JSON-safe.
       */
      transport: 'inline';
      encoding: 'base64';
      bytes: string;
    }
  | {
      /**
       * Payload is served by a remote origin.
       * `expiresAt` is mandatory: a URL without a deadline is not a contract,
       * it is a leak. Callers must not persist the URL past that instant.
       */
      transport: 'remote';
      url: string;
      expiresAt: string;
    }
  | {
      /**
       * Payload sits on the executor's local filesystem.
       * `devOnly` is a literal `true`, enforced at the type level, so a
       * production code path cannot pass a local path without a type error
       * at the call site that widens it to the generic ArtifactRef.
       */
      transport: 'local';
      path: string;
      devOnly: true;
    };

/** Stable, format-agnostic description of a CAD artifact. */
export interface ArtifactRef {
  /** Logical role inside the response, e.g. `primary` or `sidecar`. */
  role: ArtifactRole;
  /** Serialization format identifier. Extending this union is a v2 change. */
  format: ArtifactFormat;
  /** Physical unit of the geometry. v1 only guarantees millimetres. */
  units: 'mm';
  /** Payload location. */
  location: ArtifactTransport;
  /** Exact payload size in bytes. Required: enables pre-download quota checks. */
  sizeBytes: number;
  /** Lowercase hex SHA-256 of the payload. Required: enables verify + dedupe. */
  sha256: string;
  /** MIME type of the payload as served, e.g. `model/stl`. */
  mediaType: string;
  /**
   * How long the producer guarantees the payload remains retrievable.
   * `transient` payloads must be consumed before the owning job is evicted.
   */
  retention: ArtifactRetention;
}

export type ArtifactRole = 'primary' | 'sidecar';

export type ArtifactFormat =
  | 'step-ap214'
  | 'binary-stl'
  | 'ascii-stl'
  | 'gltf-binary'
  | '3mf'
  | 'gcode'
  /**
   * Structured, non-geometric findings (e.g. manufacturability analysis).
   * Consumers must not treat `units` as meaningful for this format, and the
   * payload must never be fed back into an edit.
   */
  | 'json-report';

export type ArtifactRetention = 'job-scoped' | 'session' | 'persistent';

/** Formats that carry exact B-rep geometry and are safe to re-edit. */
export const EDITABLE_FORMATS: readonly ArtifactFormat[] = ['step-ap214'];

/** Formats that are derived tessellations and must not be treated as source. */
export const DERIVED_FORMATS: readonly ArtifactFormat[] = [
  'binary-stl',
  'ascii-stl',
  'gltf-binary',
  '3mf',
  'gcode',
];

export function isEditableArtifact(ref: ArtifactRef): boolean {
  return EDITABLE_FORMATS.includes(ref.format);
}

export function isDerivedArtifact(ref: ArtifactRef): boolean {
  return DERIVED_FORMATS.includes(ref.format);
}

/**
 * A local-transport artifact is display/debug only. Callers must route
 * through the gateway to materialize a portable transport before persisting.
 */
export function isDevOnlyArtifact(ref: ArtifactRef): boolean {
  return ref.location.transport === 'local';
}

/**
 * Structural guard for untrusted input. Returns a human-readable violation
 * or `null` when the ref is contract-conformant.
 */
export function validateArtifactRef(ref: ArtifactRef): string | null {
  if (!Number.isInteger(ref.sizeBytes) || ref.sizeBytes < 0) {
    return 'sizeBytes must be a non-negative integer';
  }
  if (!/^[a-f0-9]{64}$/.test(ref.sha256)) {
    return 'sha256 must be 64 lowercase hex characters';
  }
  if (ref.location.transport === 'inline') {
    if (ref.location.encoding !== 'base64') {
      return 'inline transport only supports base64 in v1';
    }
    if (typeof ref.location.bytes !== 'string' || ref.location.bytes.length === 0) {
      return 'inline transport requires a non-empty bytes field';
    }
  }
  if (ref.location.transport === 'remote') {
    if (!/^https:\/\//.test(ref.location.url)) {
      return 'remote transport requires an https url';
    }
    if (Number.isNaN(Date.parse(ref.location.expiresAt))) {
      return 'remote transport requires a parseable expiresAt';
    }
  }
  if (ref.location.transport === 'local' && ref.location.devOnly !== true) {
    return 'local transport must be flagged devOnly';
  }
  return null;
}
