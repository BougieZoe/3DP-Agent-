import { describe, expect, it } from 'vitest';
import type { ArtifactRef, CapabilityLimits } from '../shared/domain/cad/v1';
import {
  CadLimitError,
  checkInputSize,
  checkOutputSize,
  engineDeadlineMs,
  measureInputBytes,
  totalOutputBytes,
} from './cadLimits';

const LIMITS: CapabilityLimits = {
  memoryMiB: 512,
  cpuSeconds: 90,
  inputBytes: 1024,
  outputBytes: 4096,
};

function ref(sizeBytes: number): ArtifactRef {
  return {
    role: 'sidecar',
    format: 'binary-stl',
    units: 'mm',
    location: { transport: 'inline', encoding: 'base64', bytes: 'AAAA' },
    sizeBytes,
    sha256: 'a'.repeat(64),
    mediaType: 'model/stl',
    retention: 'job-scoped',
  };
}

describe('measureInputBytes', () => {
  it('measures the utf8 size of the forwarded body', () => {
    expect(measureInputBytes({ prompt: 'box' })).toBe(
      Buffer.byteLength('{"prompt":"box"}', 'utf8'),
    );
  });

  it('counts multi-byte characters by bytes, not code units', () => {
    const body = { prompt: '立方体' };
    expect(measureInputBytes(body)).toBe(
      Buffer.byteLength(JSON.stringify(body), 'utf8'),
    );
    expect(measureInputBytes(body)).toBeGreaterThan(JSON.stringify(body).length);
  });

  it('treats an unserializable body as unbounded rather than empty', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(measureInputBytes(cyclic)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('checkInputSize', () => {
  it('passes a body at exactly the budget', () => {
    expect(checkInputSize(LIMITS, LIMITS.inputBytes)).toBeNull();
  });

  it('rejects a body one byte over the budget', () => {
    const violation = checkInputSize(LIMITS, LIMITS.inputBytes + 1);
    expect(violation).toBeInstanceOf(CadLimitError);
    expect(violation?.cadErrorCode).toBe('RESOURCE_LIMIT_EXCEEDED');
    expect(violation?.details).toMatchObject({
      limit: 'inputBytes',
      allowed: LIMITS.inputBytes,
      actual: LIMITS.inputBytes + 1,
    });
  });
});

describe('engineDeadlineMs', () => {
  it('derives the deadline from the advertised CPU budget', () => {
    expect(engineDeadlineMs(LIMITS)).toBe(90_000);
  });

  it('never returns a zero-length deadline for a sub-second budget', () => {
    expect(engineDeadlineMs({ ...LIMITS, cpuSeconds: 0.1 })).toBe(1_000);
  });
});

describe('checkOutputSize', () => {
  it('sums every artifact a job would hand back', () => {
    expect(totalOutputBytes([ref(1000), ref(2000)])).toBe(3000);
  });

  it('ignores non-finite sizes instead of producing NaN', () => {
    expect(totalOutputBytes([ref(1000), ref(Number.NaN)])).toBe(1000);
  });

  it('passes outputs that fit the budget', () => {
    expect(checkOutputSize(LIMITS, [ref(2048), ref(2048)])).toBeNull();
  });

  it('rejects the whole output set when the sum exceeds the budget', () => {
    const violation = checkOutputSize(LIMITS, [ref(4000), ref(97)]);
    expect(violation?.cadErrorCode).toBe('RESOURCE_LIMIT_EXCEEDED');
    expect(violation?.message).toContain('over the 4096-byte budget');
  });

  it('treats an empty artifact list as within budget', () => {
    expect(checkOutputSize(LIMITS, [])).toBeNull();
  });
});
