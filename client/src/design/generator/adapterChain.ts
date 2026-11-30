/**
 * Adapter chain — tries generators in priority order and pins each job to the
 * adapter that accepted it.
 *
 * Why: the UI must prefer the versioned contract without losing the ability to
 * run against a bare local bridge. Selection happens at submit time only, so a
 * job's polls always go back to the adapter that owns it.
 */
import type { GeneratorAdapter, GeneratorJob, GeneratorJobState, GeneratorRequest } from './types';

/**
 * Failure codes that mean "this adapter could not serve the request" rather
 * than "the request itself is wrong". A request framed incorrectly must not be
 * replayed downstream, and a user cancellation must never be resurrected.
 */
const FALLBACK_CODES: ReadonlySet<string> = new Set([
  'generation-failed',
  'transport-unavailable',
  'invalid-artifact',
]);

interface Route {
  adapter: GeneratorAdapter;
  job: GeneratorJob;
}

interface Trace {
  request: GeneratorRequest;
  /** Index of the adapter currently owning the job. */
  index: number;
  /** Fallback is allowed at most once per submitted job. */
  fellBack: boolean;
}

export function createAdapterChain(
  adapters: readonly GeneratorAdapter[],
  id = 'cad-chain',
): GeneratorAdapter {
  if (adapters.length === 0) throw new Error('adapter chain needs at least one adapter');

  const routes = new Map<string, Route>();
  const traces = new Map<string, Trace>();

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
      for (let index = 0; index < adapters.length; index++) {
        const adapter = adapters[index];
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
        routes.set(job.id, { adapter, job });
        traces.set(job.id, { request, index, fellBack: false });
        return job;
      }
      throw new Error(`no generator adapter could accept the request (${skipped.join('; ')})`);
    },

    async poll(handle: GeneratorJob, signal?: AbortSignal): Promise<GeneratorJobState> {
      const route = routes.get(handle.id);
      if (!route) throw new Error(`job ${handle.id} was not submitted by this chain`);

      const state = await route.adapter.poll(route.job, signal);
      if (state.status !== 'failed') return state;

      const trace = traces.get(handle.id);
      const canFallBack =
        trace !== undefined &&
        !trace.fellBack &&
        !signal?.aborted &&
        FALLBACK_CODES.has(state.code);
      if (!canFallBack || trace === undefined) return state;

      // One replay only: a request that fails downstream as well must surface
      // the original failure instead of looping through the chain.
      trace.fellBack = true;
      const skipped: string[] = [`${route.adapter.id}: ${state.code}`];

      for (let index = trace.index + 1; index < adapters.length; index++) {
        const next = adapters[index];
        try {
          if (!(await next.isAvailable())) {
            skipped.push(`${next.id}: unavailable`);
            continue;
          }
          const job = await next.submit(trace.request);
          routes.set(handle.id, { adapter: next, job });
          trace.index = index;
          return { status: 'queued' };
        } catch (err) {
          skipped.push(`${next.id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      return {
        status: 'failed',
        code: state.code,
        reason: `${state.reason} (no downstream adapter accepted the replay: ${skipped.join('; ')})`,
      };
    },
  };
}
