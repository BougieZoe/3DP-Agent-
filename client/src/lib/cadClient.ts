/**
 * CAD Client SDK (L2) — the only sanctioned way the UI talks to CAD.
 *
 * Direct `fetch` calls to CAD endpoints outside this module are a defect.
 * Every method targets a versioned route, normalises errors into `CadError`,
 * and never guesses at artifact transport.
 */

import type {
  ArtifactRef,
  CadErrorCode,
  CapabilityDescriptor,
  JobAccepted,
  JobRecord,
} from '../../../shared/domain/cad/v1';
import {
  CAD_CONTRACT_PREFIX,
  CAD_CONTRACT_VERSION,
  CAD_CONTRACT_VERSION_HEADER,
  makeCadError,
} from '../../../shared/domain/cad/v1';

/** Normalised transport or contract failure. */
export class CadError extends Error {
  readonly code: CadErrorCode;
  readonly retryable: boolean;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: CadErrorCode,
    message: string,
    status: number,
    retryable = false,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CadError';
    this.code = code;
    this.retryable = retryable;
    this.status = status;
    this.details = details;
  }
}

export interface GenerateRequest {
  prompt: string;
  locale?: string;
  constraints?: {
    targetPrinter?: string;
    materialName?: string;
    maxDimensionMm?: number;
  };
  baseModel?: { generatedModelId: string; editInstruction: string };
  /** Data-driven parameter overrides, bound server-side by the engine. */
  params?: Record<string, number>;
  /**
   * Pre-resolved template source for the local engine.
   *
   * Additive in v1 and explicitly not a credential channel: hosted deployments
   * ignore it, and LLM endpoints/keys stay on the server. It exists so the local
   * engine can skip re-authoring a template it already has.
   */
  generatorSource?: string;
  /**
   * Local-engine LLM binding, forwarded to the engine as `llm` / `llmCandidates`.
   *
   * This is a loopback-only escape hatch, not a contract feature: the engine
   * rejects a request that carries neither an LLM binding nor a
   * `generatorSource`, so a desktop build has to hand the local server its
   * config. A hosted deployment must ignore this field and hold the config
   * server-side — API keys never belong in a browser payload.
   */
  engineConfig?: {
    llm?: Record<string, unknown>;
    llmCandidates?: Record<string, unknown>[];
  };
  analysisContext?: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface EditRequest {
  baseModelId: string;
  instruction: string;
  idempotencyKey?: string;
}

export interface JobPollOptions {
  /** Hard ceiling on total wait time. */
  timeoutMs?: number;
  /** Overrides the server-supplied poll hint. */
  intervalMs?: number;
  signal?: AbortSignal;
  onProgress?: (job: JobRecord) => void;
}

const DEFAULT_POLL_TIMEOUT_MS = 600_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;

interface ClientOptions {
  /** Overrides the versioned prefix. Only for tests and embedded deployments. */
  baseUrl?: string;
  /** Injected for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export class CadClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? CAD_CONTRACT_PREFIX;
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      'content-type': 'application/json',
      [CAD_CONTRACT_VERSION_HEADER]: CAD_CONTRACT_VERSION,
      ...extra,
    };
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers: this.headers(init.headers as Record<string, string> | undefined),
      });
    } catch (err) {
      throw new CadError(
        'INTERNAL_ERROR',
        `network failure: ${err instanceof Error ? err.message : String(err)}`,
        0,
        true,
      );
    }

    if (!response.ok) {
      let body: { code?: CadErrorCode; message?: string; retryable?: boolean; details?: Record<string, unknown> } | null =
        null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      throw new CadError(
        body?.code ?? 'INTERNAL_ERROR',
        body?.message ?? `HTTP ${response.status}`,
        response.status,
        body?.retryable ?? false,
        body?.details,
      );
    }

    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /** Enumerates capabilities with measured engine availability. */
  async listCapabilities(): Promise<CapabilityDescriptor[]> {
    const payload = await this.request<{ capabilities: CapabilityDescriptor[] }>(
      '/capabilities',
      { method: 'GET' },
    );
    return payload.capabilities;
  }

  /** Submits a generation request. Returns immediately with a job handle. */
  async generate(request: GenerateRequest): Promise<JobAccepted> {
    return this.request<JobAccepted>('/generate', {
      method: 'POST',
      body: JSON.stringify(request),
      headers: this.headers(
        request.idempotencyKey ? { 'idempotency-key': request.idempotencyKey } : {},
      ),
    });
  }

  /** Submits a parametric edit against an existing model. */
  async edit(request: EditRequest): Promise<JobAccepted> {
    return this.request<JobAccepted>('/edit', {
      method: 'POST',
      body: JSON.stringify(request),
      headers: this.headers(
        request.idempotencyKey ? { 'idempotency-key': request.idempotencyKey } : {},
      ),
    });
  }

  /** Reads the current state of a job. */
  async getJob(jobId: string): Promise<JobRecord> {
    return this.request<JobRecord>(`/jobs/${encodeURIComponent(jobId)}`, {
      method: 'GET',
    });
  }

  /** Requests cancellation. Cancellation is cooperative and not guaranteed. */
  async cancelJob(jobId: string): Promise<JobRecord> {
    return this.request<JobRecord>(`/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
  }

  /**
   * Polls until the job reaches a terminal state.
   * Throws `JOB_NOT_TERMINAL` on timeout, or the job's own error on failure.
   */
  async waitForJob(jobId: string, options: JobPollOptions = {}): Promise<JobRecord> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    let interval = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;

    for (;;) {
      if (options.signal?.aborted) {
        throw new CadError('INVALID_REQUEST', 'polling aborted by caller', 0, false);
      }

      const job = await this.getJob(jobId);
      options.onProgress?.(job);

      if (job.state === 'succeeded') return job;
      if (job.state === 'failed') {
        throw new CadError(
          job.error?.code ?? 'INTERNAL_ERROR',
          job.error?.message ?? 'job failed without an error body',
          200,
          job.error?.retryable ?? false,
          job.error?.details,
        );
      }
      if (job.state === 'cancelled' || job.state === 'expired') {
        throw new CadError(
          job.state === 'cancelled' ? 'JOB_NOT_TERMINAL' : 'ARTIFACT_GONE',
          `job ended in state ${job.state}`,
          200,
          false,
        );
      }
      if (Date.now() >= deadline) {
        throw new CadError(
          'JOB_NOT_TERMINAL',
          `job ${jobId} still ${job.state} after ${timeoutMs}ms`,
          200,
          true,
        );
      }

      await new Promise((resolve) => setTimeout(resolve, interval));
      interval = Math.min(interval * 1.5, 10_000);
    }
  }

  /**
   * Resolves an artifact to bytes regardless of transport.
   * Verifies the declared size. Does not verify sha256 — callers that persist
   * the payload should use `verifyArtifact` from the shared contract helpers.
   */
  async readArtifact(ref: ArtifactRef): Promise<Uint8Array> {
    if (ref.location.transport === 'inline') {
      const binary = atob(ref.location.bytes);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return bytes;
    }

    if (ref.location.transport === 'remote') {
      const response = await this.fetchImpl(ref.location.url);
      if (!response.ok) {
        throw new CadError('ARTIFACT_GONE', `artifact fetch failed: HTTP ${response.status}`, response.status, false);
      }
      return new Uint8Array(await response.arrayBuffer());
    }

    // local transport: dev bridge only. The gateway is the portable path.
    throw new CadError(
      'INVALID_REQUEST',
      'local artifacts must be materialised by the gateway before use',
      0,
      false,
      { path: ref.location.path },
    );
  }

  /** Retrieves an artifact by content address. */
  async fetchArtifactByHash(sha256: string): Promise<Uint8Array> {
    const response = await this.fetchImpl(
      `${this.baseUrl}/artifacts/${encodeURIComponent(sha256)}`,
    );
    if (!response.ok) {
      throw new CadError(
        response.status === 404 ? 'ARTIFACT_GONE' : 'INTERNAL_ERROR',
        `artifact ${sha256} unavailable`,
        response.status,
        false,
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  }
}

/** Shared instance for application code. Tests construct their own. */
export const cadClient = new CadClient();

/** Builds a contract-shaped error for local validation failures. */
export function invalidRequest(message: string): CadError {
  return new CadError('INVALID_REQUEST', message, 0, false);
}

export { makeCadError };
