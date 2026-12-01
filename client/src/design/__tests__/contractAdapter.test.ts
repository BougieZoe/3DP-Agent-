import { describe, expect, it } from 'vitest';
import { createAdapterChain } from '../generator/adapterChain';
import { createContractAdapter } from '../generator/contractAdapter';
import { generateDesign } from '../generator/service';
import type { GeneratorAdapter } from '../generator/types';
import type { ArtifactRef, JobRecord } from '@shared/domain/cad/v1';
import { CadClient } from '../../lib/cadClient';

/** Smallest valid binary STL: 80-byte header + facet count + one 50-byte facet. */
function makeBinaryStl(): Buffer {
  const buffer = Buffer.alloc(84 + 50);
  buffer.writeUInt32LE(1, 80);
  buffer.writeFloatLE(1, 84 + 8);
  buffer.writeFloatLE(10, 84 + 12 + 4);
  buffer.writeFloatLE(10, 84 + 12 + 12 + 8);
  return buffer;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const MODEL_DOCUMENT = {
  id: 'model-1',
  origin: 'cad-generation',
  prompt: 'a 20mm cube',
  summary: 'a 20mm cube',
  params: { prompt: 'a 20mm cube', assumptions: [] },
  artifacts: [],
  provenance: { skill: 'cad', generator: 'build123d', executedBy: 'local-bridge' },
  createdAt: new Date(0).toISOString(),
  durationMs: 10,
  warnings: [],
};

function stlArtifact(bytes: Buffer, overrides: Partial<ArtifactRef> = {}): ArtifactRef {
  return {
    role: 'primary',
    format: 'binary-stl',
    units: 'mm',
    location: { transport: 'inline', encoding: 'base64', bytes: bytes.toString('base64') },
    sizeBytes: bytes.byteLength,
    sha256: 'a'.repeat(64),
    ...overrides,
  };
}

function jobRecord(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job-1',
    capabilityId: 'cad.generate.step',
    contractVersion: 'v1',
    state: 'succeeded',
    progress: { stage: 'done', percent: 100, updatedAt: new Date(0).toISOString() },
    engine: {
      name: 'local-bridge',
      version: '1.0.0',
      license: 'Apache-2.0',
      invocation: 'subprocess',
    },
    outputs: [stlArtifact(makeBinaryStl())],
    document: MODEL_DOCUMENT,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    expiresAt: new Date(1).toISOString(),
    ...overrides,
  };
}

function capability(available: boolean) {
  return {
    id: 'cad.generate.step',
    availability: available
      ? { status: 'available', engineVersion: '1.0.0' }
      : { status: 'unavailable', reason: 'bridge down' },
  };
}

/**
 * Routes the three contract endpoints the adapter uses. `job` may be a function
 * so a test can change state between polls.
 */
function client(options: {
  available?: boolean;
  capabilitiesThrows?: boolean;
  job?: JobRecord | (() => JobRecord);
  onGenerate?: (body: unknown) => void;
}): CadClient {
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/capabilities')) {
      if (options.capabilitiesThrows) throw new Error('network down');
      return jsonResponse({ capabilities: [capability(options.available ?? true)] });
    }
    if (url.endsWith('/generate') || url.endsWith('/edit')) {
      options.onGenerate?.(init?.body ? JSON.parse(String(init.body)) : null);
      return jsonResponse({
        jobId: 'job-1',
        state: 'queued',
        pollAfterMs: 1,
        createdAt: new Date(0).toISOString(),
      });
    }
    if (url.includes('/jobs/')) {
      const job = typeof options.job === 'function' ? options.job() : options.job;
      if (!job) throw new Error('no job configured');
      return jsonResponse(job);
    }
    return jsonResponse({}, 404);
  }) as typeof fetch;

  return new CadClient({ fetchImpl });
}

describe('createContractAdapter', () => {
  it('reports availability from the capability registry', async () => {
    const adapter = createContractAdapter({ client: client({ available: true }) });
    expect(await adapter.isAvailable()).toBe(true);
  });

  it('reports unavailable when the capability is not serveable', async () => {
    const adapter = createContractAdapter({ client: client({ available: false }) });
    expect(await adapter.isAvailable()).toBe(false);
  });

  it('treats an unreadable registry as unavailable', async () => {
    const adapter = createContractAdapter({ client: client({ capabilitiesThrows: true }) });
    expect(await adapter.isAvailable()).toBe(false);
  });

  it('submits the prompt plus local engine bindings', async () => {
    let body: Record<string, unknown> | null = null;
    const adapter = createContractAdapter({
      client: client({ onGenerate: (b) => { body = b as Record<string, unknown>; } }),
      generatorSource: 'import build123d',
      engineConfig: { llmCandidates: [{ model: 'local' }] },
    });

    const job = await adapter.submit({ prompt: 'a 20mm cube' });

    expect(job.id).toBe('job-1');
    expect(adapter.lastJobId()).toBe('job-1');
    expect(body).toMatchObject({
      prompt: 'a 20mm cube',
      generatorSource: 'import build123d',
      engineConfig: { llmCandidates: [{ model: 'local' }] },
    });
  });

  it('keeps polling while the job is running', async () => {
    const adapter = createContractAdapter({
      client: client({ job: jobRecord({ state: 'running', outputs: [] }) }),
    });
    await expect(adapter.poll({ id: 'job-1', provider: 'cad-contract-v1' })).resolves.toEqual({
      status: 'running',
    });
  });

  it('settles a succeeded job into a CAD payload', async () => {
    const adapter = createContractAdapter({ client: client({ job: jobRecord() }) });

    const state = await adapter.poll({ id: 'job-1', provider: 'cad-contract-v1' });

    expect(state.status).toBe('succeeded');
    if (state.status !== 'succeeded') throw new Error('unreachable');
    expect(state.payload.kind).toBe('cad');
    if (state.payload.kind !== 'cad') throw new Error('unreachable');
    expect(state.payload.result.generatedModel.id).toBe('model-1');
    expect(state.payload.result.stlBytes.byteLength).toBe(134);
  });

  it('rejects a job with no STL artifact', async () => {
    const adapter = createContractAdapter({
      client: client({
        job: jobRecord({
          outputs: [stlArtifact(makeBinaryStl(), { format: 'step-ap214' })],
        }),
      }),
    });

    const state = await adapter.poll({ id: 'job-1', provider: 'cad-contract-v1' });

    expect(state).toMatchObject({ status: 'failed', code: 'invalid-artifact' });
  });

  it('rejects a truncated STL payload', async () => {
    const empty = Buffer.alloc(84);
    const adapter = createContractAdapter({
      client: client({ job: jobRecord({ outputs: [stlArtifact(empty)] }) }),
    });

    const state = await adapter.poll({ id: 'job-1', provider: 'cad-contract-v1' });

    expect(state).toMatchObject({ status: 'failed', code: 'invalid-artifact' });
  });

  it('rejects a job without a generation document', async () => {
    const adapter = createContractAdapter({
      client: client({ job: jobRecord({ document: undefined }) }),
    });

    const state = await adapter.poll({ id: 'job-1', provider: 'cad-contract-v1' });

    expect(state).toMatchObject({ status: 'failed', code: 'invalid-artifact' });
  });

  it('maps engine timeouts onto generation-timeout', async () => {
    const adapter = createContractAdapter({
      client: client({
        job: jobRecord({
          state: 'failed',
          outputs: [],
          error: { code: 'ENGINE_TIMEOUT', message: 'engine timed out' },
        }),
      }),
    });

    const state = await adapter.poll({ id: 'job-1', provider: 'cad-contract-v1' });

    expect(state).toMatchObject({ status: 'failed', code: 'generation-timeout' });
  });

  it('maps cancellation onto cancelled', async () => {
    const adapter = createContractAdapter({
      client: client({ job: jobRecord({ state: 'cancelled', outputs: [] }) }),
    });

    const state = await adapter.poll({ id: 'job-1', provider: 'cad-contract-v1' });

    expect(state).toMatchObject({ status: 'failed', code: 'cancelled' });
  });

  it('reads a remote artifact through its URL', async () => {
    const bytes = makeBinaryStl();
    const fetchImpl = (async (input: unknown) => {
      const url = String(input);
      if (url.startsWith('https://cdn.example.com/')) {
        return new Response(new Uint8Array(bytes), { status: 200 });
      }
      if (url.includes('/capabilities')) return jsonResponse({ capabilities: [capability(true)] });
      return jsonResponse(
        jobRecord({
          outputs: [
            stlArtifact(bytes, {
              location: {
                transport: 'remote',
                url: 'https://cdn.example.com/artifacts/abc.stl',
                expiresAt: '2099-01-01T00:00:00.000Z',
              },
            }),
          ],
        }),
      );
    }) as typeof fetch;

    const adapter = createContractAdapter({ client: new CadClient({ fetchImpl }) });
    const state = await adapter.poll({ id: 'job-1', provider: 'cad-contract-v1' });

    expect(state.status).toBe('succeeded');
  });

  it('runs end to end through the generator facade', async () => {
    const adapter = createContractAdapter({ client: client({ job: jobRecord() }) });

    const outcome = await generateDesign({ prompt: 'a 20mm cube' }, adapter);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('unreachable');
    expect(outcome.result.modelId).toBe('model-1');
    expect(outcome.result.stlBytes.byteLength).toBe(134);
  });
});

describe('createAdapterChain', () => {
  function stubAdapter(id: string, available: boolean): GeneratorAdapter & { polls: number } {
    const stub = {
      id,
      polls: 0,
      isAvailable: async () => available,
      submit: async () => ({ id: `${id}-job`, provider: id }),
      poll: async () => {
        stub.polls += 1;
        return { status: 'running' as const };
      },
    };
    return stub;
  }

  it('routes to the first available adapter', async () => {
    const primary = stubAdapter('primary', false);
    const secondary = stubAdapter('secondary', true);
    const chain = createAdapterChain([primary, secondary]);

    const job = await chain.submit({ prompt: 'cube' });
    await chain.poll(job);

    expect(job.id).toBe('secondary-job');
    expect(primary.polls).toBe(0);
    expect(secondary.polls).toBe(1);
  });

  it('pins each job to the adapter that accepted it', async () => {
    const first = stubAdapter('first', true);
    const second = stubAdapter('second', true);
    const chain = createAdapterChain([first, second]);

    const job = await chain.submit({ prompt: 'cube' });
    await chain.poll(job);

    expect(job.id).toBe('first-job');
    expect(first.polls).toBe(1);
    expect(second.polls).toBe(0);
  });

  it('fails when no adapter can take the request', async () => {
    const chain = createAdapterChain([stubAdapter('a', false), stubAdapter('b', false)]);
    await expect(chain.submit({ prompt: 'cube' })).rejects.toThrow(/no generator adapter/);
  });

  /** Adapter whose poll returns a scripted sequence, then repeats the last step. */
  function scripted(id: string, steps: Array<'running' | 'failed'>, code = 'generation-failed') {
    const counts = { submits: 0, polls: 0 };
    const adapter = {
      id,
      isAvailable: async () => true,
      submit: async () => {
        counts.submits += 1;
        return { id: `${id}-job-${counts.submits}`, provider: id };
      },
      poll: async () => {
        const step = steps[Math.min(counts.polls, steps.length - 1)];
        counts.polls += 1;
        return step === 'failed'
          ? { status: 'failed' as const, code, reason: 'engine refused' }
          : { status: 'running' as const };
      },
    };
    return { adapter, counts };
  }

  it('replays the request downstream when the owning adapter fails', async () => {
    const primary = scripted('primary', ['failed']);
    const secondary = scripted('secondary', ['running']);
    const chain = createAdapterChain([primary.adapter, secondary.adapter]);

    const job = await chain.submit({ prompt: 'cube' });
    expect(job.id).toBe('primary-job-1');

    expect((await chain.poll(job)).status).toBe('queued');
    expect(secondary.counts.submits).toBe(1);

    expect((await chain.poll(job)).status).toBe('running');
    expect(secondary.counts.polls).toBe(1);
    expect(primary.counts.polls).toBe(1);
  });

  it('replays at most once so a double failure surfaces', async () => {
    const primary = scripted('primary', ['failed']);
    const secondary = scripted('secondary', ['failed']);
    const chain = createAdapterChain([primary.adapter, secondary.adapter]);

    const job = await chain.submit({ prompt: 'cube' });
    expect((await chain.poll(job)).status).toBe('queued');

    const second = await chain.poll(job);
    expect(second.status).toBe('failed');
    expect(secondary.counts.submits).toBe(1);
  });

  it('never replays a cancellation', async () => {
    const primary = scripted('primary', ['failed'], 'cancelled');
    const secondary = scripted('secondary', ['running']);
    const chain = createAdapterChain([primary.adapter, secondary.adapter]);

    const job = await chain.submit({ prompt: 'cube' });
    const state = await chain.poll(job);

    expect(state.status).toBe('failed');
    expect(secondary.counts.submits).toBe(0);
  });

  it('rejects polling a job it never submitted', async () => {
    const chain = createAdapterChain([stubAdapter('a', true)]);
    await expect(chain.poll({ id: 'ghost-job', provider: 'a' })).rejects.toThrow(/not submitted/);
  });
});
