/**
 * Contract adapter — the only UI-side code that speaks CAD capability contract v1.
 *
 * The generator facade above this layer (`service.ts`) owns the inbound STL
 * contract and the poll budget; it must not care whether a job settles on the
 * first poll (legacy bridge) or after a real queue. This adapter submits through
 * the shared SDK, so every transport the contract allows — inline, remote and
 * (dev-only) local — is resolved by one code path instead of `fetch` calls
 * scattered across components.
 */
import type { ArtifactRef, JobRecord } from '@shared/domain/cad/v1';
import type { GeneratedModel } from '@shared/domain/generatedModel';

import { CadError, cadClient } from '../../lib/cadClient';
import type { CadClient } from '../../lib/cadClient';
import type { GenerationError, GeneratorAdapter, GeneratorJobState, GeneratorRequest } from './types';

/** Capability that must be available before a generation is worth submitting. */
const GENERATE_CAPABILITY_ID = 'cad.generate.step';

/** Formats the facade accepts as "the model". Derived tessellations, never STEP. */
const STL_FORMATS: readonly ArtifactRef['format'][] = ['binary-stl', 'ascii-stl'];

/** A binary STL with zero facets is 84 bytes; anything at or below that is empty. */
const MIN_STL_BYTES = 84;

export interface ContractAdapterOptions {
  client?: CadClient;
  /**
   * Pre-resolved template source for the local engine. Forwarded as-is; hosted
   * deployments ignore it. Never carry LLM credentials through this field.
   */
  generatorSource?: string;
  /**
   * Loopback-only LLM binding. The engine rejects a request that carries neither
   * this nor a `generatorSource`, so a desktop build has to pass its local config
   * through. A hosted deployment must leave it out.
   */
  engineConfig?: {
    llm?: Record<string, unknown>;
    llmCandidates?: Record<string, unknown>[];
  };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Maps a contract failure onto the codes the facade can branch on. */
function mapFailure(job: JobRecord): GenerationError['code'] {
  if (job.state === 'cancelled') return 'cancelled';
  if (job.error?.code === 'ENGINE_TIMEOUT') return 'generation-timeout';
  if (job.error?.code === 'ARTIFACT_GONE' || job.state === 'expired') return 'invalid-artifact';
  return 'generation-failed';
}

function selectStl(job: JobRecord): ArtifactRef | undefined {
  return job.outputs.find((ref) => STL_FORMATS.includes(ref.format));
}

/**
 * Adapter plus the id of the last job it submitted.
 *
 * The generator facade intentionally hides job handles, but the UI still needs
 * one to re-read an artifact (STEP download) through the contract instead of a
 * legacy endpoint.
 */
export type ContractAdapter = GeneratorAdapter & { lastJobId: () => string | null };

export function createContractAdapter(options: ContractAdapterOptions = {}): ContractAdapter {
  const client = options.client ?? cadClient;
  let lastJobId: string | null = null;

  return {
    id: 'cad-contract-v1',
    lastJobId: () => lastJobId,

    async isAvailable(): Promise<boolean> {
      try {
        const capabilities = await client.listCapabilities();
        const descriptor = capabilities.find((c) => c.id === GENERATE_CAPABILITY_ID);
        return descriptor?.availability.status === 'available';
      } catch {
        // A capability registry that cannot be read is not an available engine.
        return false;
      }
    },

    async submit(request: GeneratorRequest) {
      const accepted = await client.generate({
        prompt: request.prompt,
        locale: request.locale,
        constraints: request.constraints,
        baseModel: request.baseModel,
        params: request.params,
        ...(options.generatorSource ? { generatorSource: options.generatorSource } : {}),
        ...(options.engineConfig ? { engineConfig: options.engineConfig } : {}),
      });
      lastJobId = accepted.jobId;
      return { id: accepted.jobId, provider: 'cad-contract-v1' };
    },

    async poll(handle, signal): Promise<GeneratorJobState> {
      if (signal?.aborted) {
        return { status: 'failed', code: 'cancelled', reason: 'cancelled' };
      }

      let job: JobRecord;
      try {
        job = await client.getJob(handle.id);
      } catch (err) {
        return { status: 'failed', code: 'transport-unavailable', reason: describe(err) };
      }

      if (job.state === 'queued' || job.state === 'running') {
        return { status: job.state };
      }

      if (job.state !== 'succeeded') {
        return {
          status: 'failed',
          code: mapFailure(job),
          reason: job.error?.message ?? `job ${job.state}`,
        };
      }

      const stl = selectStl(job);
      if (!stl) {
        return { status: 'failed', code: 'invalid-artifact', reason: 'job produced no STL artifact' };
      }

      let bytes: Uint8Array;
      try {
        bytes = await client.readArtifact(stl);
      } catch (err) {
        return { status: 'failed', code: 'invalid-artifact', reason: describe(err) };
      }

      if (bytes.byteLength <= MIN_STL_BYTES) {
        return {
          status: 'failed',
          code: 'invalid-artifact',
          reason: `STL payload too small (${bytes.byteLength} bytes)`,
        };
      }

      const document = job.document;
      if (!isRecord(document) || typeof document.id !== 'string') {
        return {
          status: 'failed',
          code: 'invalid-artifact',
          reason: 'job returned no generation document',
        };
      }

      return {
        status: 'succeeded',
        payload: {
          kind: 'cad',
          result: {
            generatedModel: document as unknown as GeneratedModel,
            stlBytes: toArrayBuffer(bytes),
            attempts: 1,
          },
        },
      };
    },
  };
}
