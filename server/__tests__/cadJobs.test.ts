import { afterEach, describe, expect, it } from 'vitest';
import { cancelJob, getJob, resetJobs, submitJob } from '../cadJobs';
import { canTransition, isTerminal } from '../../shared/domain/cad/v1';

const BASE = {
  capabilityId: 'cad.generate.step',
  engineName: 'build123d',
  engineVersion: '0.13.0',
  engineLicense: 'Apache-2.0',
  invocation: 'subprocess' as const,
  input: { prompt: 'a 20mm cube' },
};

function artifact() {
  return {
    role: 'sidecar' as const,
    format: 'binary-stl' as const,
    units: 'mm' as const,
    location: { transport: 'inline' as const, encoding: 'base64' as const, bytes: 'AAAA' },
    sizeBytes: 3,
    sha256: 'deadbeef',
    mediaType: 'model/stl',
    retention: 'job-scoped' as const,
  };
}

async function settle(jobId: string, maxTicks = 200) {
  for (let i = 0; i < maxTicks; i += 1) {
    const record = getJob(jobId);
    if (record && isTerminal(record.state)) return record;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`job ${jobId} did not settle`);
}

afterEach(() => resetJobs());

describe('cad job lifecycle', () => {
  it('accepts a job and reaches succeeded with outputs', async () => {
    const accepted = submitJob({
      ...BASE,
      executor: async () => ({
        outputs: [artifact()],
        engine: { name: 'build123d', version: '0.13.0', license: 'Apache-2.0', invocation: 'subprocess' },
      }),
    });

    expect(accepted.state).toBe('queued');
    expect(accepted.pollAfterMs).toBeGreaterThan(0);

    const done = await settle(accepted.jobId);
    expect(done.state).toBe('succeeded');
    expect(done.outputs).toHaveLength(1);
    expect(done.progress.percent).toBe(100);
  });

  it('records the probed engine version, not a placeholder', async () => {
    const accepted = submitJob({
      ...BASE,
      engineVersion: '9.9.9-probed',
      executor: async () => ({
        outputs: [artifact()],
        engine: {
          name: 'build123d',
          version: '9.9.9-probed',
          license: 'Apache-2.0',
          invocation: 'subprocess',
        },
      }),
    });

    const done = await settle(accepted.jobId);
    expect(done.engine.version).toBe('9.9.9-probed');
  });

  it('reports failure as a failed terminal state with an error', async () => {
    const accepted = submitJob({
      ...BASE,
      executor: async () => {
        throw new Error('sandbox exploded');
      },
    });

    const done = await settle(accepted.jobId);
    expect(done.state).toBe('failed');
    expect(done.error?.code).toBe('ENGINE_FAILED');
    expect(done.error?.message).toContain('sandbox exploded');
    expect(done.outputs).toHaveLength(0);
  });

  it('cancels a job and drops its outputs', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const accepted = submitJob({
      ...BASE,
      executor: async () => {
        await gate;
        return {
          outputs: [artifact()],
          engine: { name: 'build123d', version: '0.13.0', license: 'Apache-2.0', invocation: 'subprocess' },
        };
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    const cancelled = cancelJob(accepted.jobId);
    expect(cancelled?.state).toBe('cancelled');

    release?.();
    const done = await settle(accepted.jobId);
    expect(done.state).toBe('cancelled');
    expect(done.outputs).toHaveLength(0);
  });

  it('replays the same job for a repeated idempotency key', async () => {
    const first = submitJob({
      ...BASE,
      idempotencyKey: 'key-1',
      executor: async () => ({
        outputs: [artifact()],
        engine: { name: 'build123d', version: '0.13.0', license: 'Apache-2.0', invocation: 'subprocess' },
      }),
    });
    const second = submitJob({
      ...BASE,
      idempotencyKey: 'key-1',
      executor: async () => ({
        outputs: [artifact()],
        engine: { name: 'build123d', version: '0.13.0', license: 'Apache-2.0', invocation: 'subprocess' },
      }),
    });

    expect(second.jobId).toBe(first.jobId);
    await settle(first.jobId);
  });

  it('returns null for an unknown job', () => {
    expect(getJob('nope')).toBeNull();
    expect(cancelJob('nope')).toBeNull();
  });
});

describe('job state machine', () => {
  it('holds the documented transitions', () => {
    expect(canTransition('queued', 'running')).toBe(true);
    expect(canTransition('running', 'succeeded')).toBe(true);
    expect(canTransition('succeeded', 'running')).toBe(false);
    expect(canTransition('cancelled', 'succeeded')).toBe(false);
    expect(isTerminal('expired')).toBe(true);
    expect(isTerminal('running')).toBe(false);
  });
});
