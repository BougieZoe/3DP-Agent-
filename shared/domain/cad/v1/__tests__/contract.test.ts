/**
 * Contract v1 conformance tests.
 * These guard the external promise, not the implementation.
 */

import { describe, expect, it } from 'vitest';
import {
  CAD_CONTRACT_PREFIX,
  CAD_CONTRACT_VERSION,
  applyProgress,
  canTransition,
  isDerivedArtifact,
  isEditableArtifact,
  isRetryable,
  isTerminal,
  makeCadError,
  resolveRequestVersion,
  validateArtifactRef,
  validateDescriptor,
  type ArtifactRef,
  type CapabilityDescriptor,
  type JobRecord,
} from '../index';

const VALID_SHA = 'a'.repeat(64);

function inlineRef(overrides: Partial<ArtifactRef> = {}): ArtifactRef {
  return {
    role: 'primary',
    format: 'step-ap214',
    units: 'mm',
    location: { transport: 'inline', encoding: 'base64', bytes: 'AAAA' },
    sizeBytes: 4,
    sha256: VALID_SHA,
    mediaType: 'application/step',
    retention: 'job-scoped',
    ...overrides,
  };
}

describe('artifact reference', () => {
  it('accepts a well-formed inline artifact', () => {
    expect(validateArtifactRef(inlineRef())).toBeNull();
  });

  it('rejects inline artifact without explicit bytes', () => {
    const ref = inlineRef({
      location: { transport: 'inline', encoding: 'base64' } as ArtifactRef['location'],
    });
    expect(validateArtifactRef(ref)).toMatch(/non-empty bytes/);
  });

  it('rejects remote artifact over plain http', () => {
    const ref = inlineRef({
      location: { transport: 'remote', url: 'http://x/y.step', expiresAt: new Date().toISOString() },
    });
    expect(validateArtifactRef(ref)).toMatch(/https/);
  });

  it('rejects remote artifact without a deadline', () => {
    const ref = inlineRef({
      location: { transport: 'remote', url: 'https://x/y.step', expiresAt: 'not-a-date' },
    });
    expect(validateArtifactRef(ref)).toMatch(/expiresAt/);
  });

  it('rejects local artifact that is not flagged devOnly', () => {
    const ref = inlineRef({
      location: { transport: 'local', path: '/tmp/x.step', devOnly: false } as ArtifactRef['location'],
    });
    expect(validateArtifactRef(ref)).toMatch(/devOnly/);
  });

  it('rejects an artifact without content addressing', () => {
    expect(validateArtifactRef(inlineRef({ sha256: 'short' }))).toMatch(/sha256/);
    expect(validateArtifactRef(inlineRef({ sizeBytes: -1 }))).toMatch(/sizeBytes/);
  });

  it('separates editable B-rep from derived tessellations', () => {
    expect(isEditableArtifact(inlineRef({ format: 'step-ap214' }))).toBe(true);
    expect(isDerivedArtifact(inlineRef({ format: 'binary-stl' }))).toBe(true);
    expect(isEditableArtifact(inlineRef({ format: 'binary-stl' }))).toBe(false);
  });
});

describe('job state machine', () => {
  it('treats succeeded, failed, cancelled and expired as terminal', () => {
    expect(isTerminal('succeeded')).toBe(true);
    expect(isTerminal('failed')).toBe(true);
    expect(isTerminal('cancelled')).toBe(true);
    expect(isTerminal('expired')).toBe(true);
    expect(isTerminal('running')).toBe(false);
  });

  it('forbids backward transitions', () => {
    expect(canTransition('queued', 'running')).toBe(true);
    expect(canTransition('succeeded', 'running')).toBe(false);
    expect(canTransition('expired', 'queued')).toBe(false);
    expect(canTransition('running', 'queued')).toBe(false);
  });

  it('keeps progress monotonic', () => {
    const record = {
      progress: { stage: 'meshing', percent: 40, updatedAt: '2026-11-30T00:00:00Z' },
      updatedAt: '2026-11-30T00:00:00Z',
    } as JobRecord;
    const next = applyProgress(record, {
      stage: 'analyzing',
      percent: 10,
      updatedAt: '2026-11-30T00:01:00Z',
    });
    expect(next.progress.percent).toBe(40);
    expect(next.progress.stage).toBe('analyzing');
  });
});

describe('capability descriptor', () => {
  const base: CapabilityDescriptor = {
    id: 'cad.generate.step',
    version: '1.0.0',
    contractVersion: 'v1',
    summary: 'Generate STEP',
    mode: 'job',
    produces: ['step-ap214'],
    consumes: [],
    limits: { memoryMiB: 1953, cpuSeconds: 120, outputBytes: 104_857_600, inputBytes: 2_097_152 },
    engineName: 'build123d',
    availability: { status: 'available', checkedAt: '2026-11-30T00:00:00Z', engineVersion: '0.13.0' },
    supportedContractVersions: ['v1'],
  };

  it('accepts a measured, available descriptor', () => {
    expect(validateDescriptor(base)).toBeNull();
  });

  it('rejects available without a measured engine version', () => {
    const descriptor = {
      ...base,
      availability: { status: 'available', checkedAt: '2026-11-30T00:00:00Z', engineVersion: '' },
    } as CapabilityDescriptor;
    expect(validateDescriptor(descriptor)).toMatch(/engineVersion/);
  });

  it('rejects a malformed capability id', () => {
    expect(validateDescriptor({ ...base, id: 'CAD_Generate' })).toMatch(/dotted lowercase/);
  });

  it('rejects a capability that produces nothing', () => {
    expect(validateDescriptor({ ...base, produces: [] })).toMatch(/at least one output/);
  });
});

describe('contract versioning', () => {
  it('defaults an absent version header to v1', () => {
    expect(resolveRequestVersion(undefined)).toBe(CAD_CONTRACT_VERSION);
  });

  it('accepts the pinned v1 header', () => {
    expect(resolveRequestVersion('v1')).toBe('v1');
  });

  it('rejects an unknown version', () => {
    expect(resolveRequestVersion('v2')).toBeNull();
    expect(resolveRequestVersion('v0')).toBeNull();
  });

  it('mounts under a versioned prefix', () => {
    expect(CAD_CONTRACT_PREFIX).toBe('/api/cad/v1');
  });
});

describe('error contract', () => {
  it('marks engine failures retryable and validation failures not', () => {
    expect(isRetryable('ENGINE_TIMEOUT')).toBe(true);
    expect(isRetryable('INVALID_REQUEST')).toBe(false);
    expect(isRetryable('SANDBOX_VIOLATION')).toBe(false);
  });

  it('derives the retryable flag from the code', () => {
    expect(makeCadError('ENGINE_FAILED', 'boom').retryable).toBe(true);
    expect(makeCadError('ARTIFACT_GONE', 'gone').retryable).toBe(false);
  });
});
