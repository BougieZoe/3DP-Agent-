/**
 * Adapter chain — tries generators in priority order and pins each job to the
 * adapter that accepted it.
 *
 * Why: the UI must prefer the versioned contract without losing the ability to
 * run against a bare local bridge. Selection happens at submit time only, so a
 * job's polls always go back to the adapter that owns it.
 */
import type { GeneratorAdapter, GeneratorJob, GeneratorJobState, GeneratorRequest } from './types';

export function createAdapterChain(
  adapters: readonly GeneratorAdapter[],
  id = 'cad-chain',
): GeneratorAdapter {
  if (adapters.length === 0) throw new Error('adapter chain needs at least one adapter');

  const routes = new Map<string, GeneratorAdapter>();

  return {
    id,

    async isAvailable(): Promise<boolean> {
      for (const adapter of adapters) {
        try {
          if (await adapter.isAvailable()) return true;
        } catch {
          // An adapter that throws on probe is treated as unavailable; the next
          // one may still serve the request.
        }
      }
      return false;
    },

    async submit(request: GeneratorRequest): Promise<GeneratorJob> {
      const skipped: string[] = [];
      for (const adapter of adapters) {
        let available: boolean;
        try {
          available = await adapter.isAvailable();
        } catch (err) {
          skipped.push(`${adapter.id}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        if (!available) {
          skipped.push(`${adapter.id}: unavailable`);
          continue;
        }
        const job = await adapter.submit(request);
        routes.set(job.id, adapter);
        return job;
      }
      throw new Error(`no generator adapter could accept the request (${skipped.join('; ')})`);
    },

    async poll(handle: GeneratorJob, signal?: AbortSignal): Promise<GeneratorJobState> {
      const adapter = routes.get(handle.id);
      if (!adapter) throw new Error(`job ${handle.id} was not submitted by this chain`);
      return adapter.poll(handle, signal);
    },
  };
}
