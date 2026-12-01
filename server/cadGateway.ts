/**
 * CAD Gateway v1 — the contract-facing surface.
 *
 * Pattern: strangler façade. The v1 routes are the published contract; they
 * delegate to the existing bridge implementation behind a version-neutral
 * adapter. Replacing the adapter does not change the contract.
 *
 * Every response is contract-shaped. No legacy field names reach the caller.
 */

import express, { Router, type Request, type Response } from 'express';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type {
  ArtifactRef,
  ArtifactTransport,
  CadErrorBody,
  EngineIdentity,
} from '../shared/domain/cad/v1';
import {
  CAD_CONTRACT_VERSION,
  CAD_CONTRACT_VERSION_HEADER,
  makeCadError,
  resolveRequestVersion,
  validateDescriptor,
} from '../shared/domain/cad/v1';
import { buildArtifactUrl, getArtifactStore } from './cadArtifactStore';
import { describeEngineTimings, timedEngineCall } from './cadEngineTiming';
import {
  checkInputSize,
  checkOutputSize,
  describeBudget,
  engineDeadlineMs,
  measureInputBytes,
} from './cadLimits';
import { CAD_LIMITS, getCapability, listCapabilities } from './cadRegistry';
import { cancelJob, findArtifact, getJob, submitJob } from './cadJobs';

/** Identity recorded when the legacy bridge produced the artifact. */
const LEGACY_ENGINE = {
  name: 'build123d',
  license: 'Apache-2.0',
  invocation: 'subprocess' as const,
};

/**
 * Forwards the engine config a loopback client supplies.
 *
 * The legacy engine rejects a request carrying neither an LLM binding nor a
 * `generatorSource`, so a desktop build has to pass its local config along.
 * Only the two engine keys are lifted out: the rest of `engineConfig` is dropped
 * rather than splatted into the engine body, so this does not become a generic
 * body-override channel. Hosted deployments omit the field and keep the binding
 * server-side.
 */
const ENGINE_CONFIG_KEYS = ['llm', 'llmCandidates'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function withEngineConfig(body: Record<string, unknown>): Record<string, unknown> {
  const raw = body.engineConfig;
  if (!isPlainObject(raw)) return body;

  const forwarded: Record<string, unknown> = { ...body };
  delete forwarded.engineConfig;
  for (const key of ENGINE_CONFIG_KEYS) {
    const value = raw[key];
    // Shape-checked per key: a malformed binding is dropped, never coerced.
    if (key === 'llmCandidates' ? Array.isArray(value) : isPlainObject(value)) {
      forwarded[key] = value;
    }
  }
  return forwarded;
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function sendError(res: Response, status: number, body: CadErrorBody): void {
  res.status(status).json(body);
}

/**
 * Shape of the legacy bridge success payload. Kept deliberately narrow: if the
 * legacy shape changes, this adapter breaks loudly instead of silently
 * forwarding new fields into the v1 contract.
 */
interface LegacyBridgePayload {
  model?: {
    id?: string;
    artifacts?: Array<{
      kind?: string;
      format?: string;
      role?: string;
      sizeBytes?: number;
      sha256?: string;
      location?: { type?: string; path?: string };
    }>;
  };
  stlBase64?: string;
}

/**
 * Picks the best transport a payload can be published under.
 *
 * Materialization wins whenever an https origin is configured, because a
 * shareable URL is the only form a remote caller can consume. When it fails or
 * no origin exists, the caller-supplied fallback is used verbatim so the
 * response stays honest about where the bytes actually are.
 */
async function publishArtifact(input: {
  sourcePath: string;
  mediaType: string;
  ttlMs?: number;
}): Promise<{ location: ArtifactTransport; sha256: string; sizeBytes: number } | null> {
  const result = await getArtifactStore().materialize(input);
  if (!result.ok) return null;
  const url = buildArtifactUrl(result.artifact.sha256);
  if (url === null) return null;
  return {
    location: {
      transport: 'remote',
      url,
      expiresAt: new Date(result.artifact.expiresAtMs).toISOString(),
    },
    sha256: result.artifact.sha256,
    sizeBytes: result.artifact.sizeBytes,
  };
}

/** Converts one legacy artifact into a v1 ArtifactRef. */
async function toArtifactRefs(payload: LegacyBridgePayload): Promise<ArtifactRef[]> {
  const refs: ArtifactRef[] = [];
  const legacyArtifacts = payload.model?.artifacts ?? [];

  const stlBase64 = payload.stlBase64;
  if (typeof stlBase64 === 'string' && stlBase64.length > 0) {
    const bytes = Buffer.from(stlBase64, 'base64');
    const sha256 = sha256Hex(bytes);
    refs.push({
      role: 'sidecar',
      format: 'binary-stl',
      units: 'mm',
      location: { transport: 'inline', encoding: 'base64', bytes: stlBase64 },
      sizeBytes: bytes.byteLength,
      sha256,
      mediaType: 'model/stl',
      retention: 'job-scoped',
    });
  }

  for (const artifact of legacyArtifacts) {
    if (artifact.kind === 'step' && artifact.location?.type === 'local-path' && artifact.location.path) {
      const sourcePath = artifact.location.path;
      // Upstream size/sha are advisory only; the store recomputes both from the
      // bytes on disk so a stale manifest cannot poison the contract.
      const published = await publishArtifact({
        sourcePath,
        mediaType: 'application/step',
      });
      if (published !== null) {
        refs.push({
          role: 'primary',
          format: 'step-ap214',
          units: 'mm',
          location: published.location,
          sizeBytes: published.sizeBytes,
          sha256: published.sha256,
          mediaType: 'application/step',
          retention: 'session',
        });
        continue;
      }
      refs.push({
        role: 'primary',
        format: 'step-ap214',
        units: 'mm',
        location: {
          transport: 'local',
          path: sourcePath,
          devOnly: true,
        },
        sizeBytes: artifact.sizeBytes ?? 0,
        sha256: artifact.sha256 ?? '',
        mediaType: 'application/step',
        retention: 'session',
      });
    }
  }

  return refs;
}

/** Posts to the legacy bridge endpoint inside the same process. */
async function callLegacyBridge(
  pathname: string,
  body: unknown,
  timeoutMs: number,
): Promise<LegacyBridgePayload> {
  const port = process.env.PORT ?? '3001';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/cad/generate${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`legacy bridge HTTP ${response.status}: ${text.slice(0, 400)}`);
    }
    return JSON.parse(text) as LegacyBridgePayload;
  } finally {
    clearTimeout(timer);
  }
}

export function createCadGatewayRouter(): Router {
  const router = Router();
  // The parser ceiling is derived from the budget the registry advertises, so a
  // body too large to parse is rejected for the same reason a body too large to
  // forward is: it exceeds the capability's declared inputBytes.
  router.use(express.json({ limit: CAD_LIMITS.inputBytes }));

  // Version gate: every request must target a supported contract version.
  router.use((req: Request, res: Response, next: () => void) => {
    const version = resolveRequestVersion(req.headers[CAD_CONTRACT_VERSION_HEADER]);
    if (version === null) {
      sendError(
        res,
        400,
        makeCadError(
          'UNSUPPORTED_CONTRACT_VERSION',
          `supported contract version: ${CAD_CONTRACT_VERSION}`,
        ),
      );
      return;
    }
    res.setHeader(CAD_CONTRACT_VERSION_HEADER, CAD_CONTRACT_VERSION);
    next();
  });

  router.get('/capabilities', async (_req: Request, res: Response) => {
    res.json({ contractVersion: CAD_CONTRACT_VERSION, capabilities: await listCapabilities() });
  });

  router.get('/health', async (_req: Request, res: Response) => {
    const capabilities = await listCapabilities();
    const problems = capabilities
      .map((c) => validateDescriptor(c))
      .filter((v): v is string => v !== null);
    res.status(problems.length === 0 ? 200 : 500).json({
      contractVersion: CAD_CONTRACT_VERSION,
      capabilities: capabilities.length,
      available: capabilities.filter((c) => c.availability.status === 'available').length,
      problems,
    });
  });

  /**
   * Operational read-out for engine wall-clock time.
   *
   * Not part of the capability contract: no capability declares it, no client
   * needs it to do work, and it can be dropped without a version bump. It exists
   * so the advertised `cpuSeconds` can be judged against observed durations.
   */
  router.get('/ops/engine-timings', (_req: Request, res: Response) => {
    res.json({ contractVersion: CAD_CONTRACT_VERSION, engine: describeEngineTimings() });
  });

  router.post('/generate', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const engineBody = withEngineConfig(body);
    if (typeof body.prompt !== 'string' || body.prompt.trim().length === 0) {
      sendError(res, 400, makeCadError('INVALID_REQUEST', 'prompt must be a non-empty string'));
      return;
    }

    const descriptor = await getCapability('cad.generate.step');
    if (!descriptor || descriptor.availability.status !== 'available') {
      sendError(
        res,
        503,
        makeCadError(
          'ENGINE_NOT_AVAILABLE',
          descriptor?.availability.status === 'unavailable'
            ? descriptor.availability.reason
            : 'cad.generate.step is not registered',
        ),
      );
      return;
    }

    const inputViolation = checkInputSize(descriptor.limits, measureInputBytes(engineBody));
    if (inputViolation) {
      sendError(
        res,
        413,
        makeCadError('RESOURCE_LIMIT_EXCEEDED', inputViolation.message, {
          ...inputViolation.details,
          budget: describeBudget(descriptor.limits),
        }),
      );
      return;
    }

    // Narrowed once here: the executor closure below outlives this scope.
    const engineVersion: string = descriptor.availability.engineVersion;

    const idempotencyKey =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : undefined;

    const accepted = submitJob({
      capabilityId: 'cad.generate.step',
      engineName: LEGACY_ENGINE.name,
      engineVersion: engineVersion,
      engineLicense: LEGACY_ENGINE.license,
      invocation: LEGACY_ENGINE.invocation,
      idempotencyKey,
      input: engineBody,
      executor: async (_record, report) => {
        report({ stage: 'authoring', percent: 20 });
        // Timed for ops only: the deadline in force, and the failure semantics
        // (the error is rethrown untouched), are exactly what they were before.
        const deadlineMs = engineDeadlineMs(descriptor.limits);
        const payload = await timedEngineCall('cad.generate.step', deadlineMs, () =>
          callLegacyBridge('', engineBody, deadlineMs),
        );
        report({ stage: 'meshing', percent: 80 });
        const outputs = await toArtifactRefs(payload);
        if (outputs.length === 0) {
          throw new Error('legacy bridge produced no convertible artifact');
        }
        // Checked before the job is marked succeeded: an over-budget artifact
        // set must fail the record, never reach the caller as a result.
        const outputViolation = checkOutputSize(descriptor.limits, outputs);
        if (outputViolation) throw outputViolation;
        return {
          outputs,
          engine: {
            name: LEGACY_ENGINE.name,
            version: engineVersion,
            license: LEGACY_ENGINE.license,
            invocation: LEGACY_ENGINE.invocation,
          } satisfies EngineIdentity,
          // The legacy model document is forwarded verbatim: the adapter narrows
          // it only for artifact extraction, and rebuilding it here would drop
          // every field the caller needs to re-edit the part.
          ...(payload.model
            ? { document: payload.model as unknown as Record<string, unknown> }
            : {}),
        };
      },
    });

    res.status(202).json(accepted);
  });

  router.post('/edit', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const engineBody = withEngineConfig(body);
    if (typeof body.baseModelId !== 'string' || typeof body.instruction !== 'string') {
      sendError(
        res,
        400,
        makeCadError('INVALID_REQUEST', 'baseModelId and instruction are required'),
      );
      return;
    }

    const descriptor = await getCapability('cad.edit.step');
    if (!descriptor || descriptor.availability.status !== 'available') {
      sendError(
        res,
        503,
        makeCadError(
          'ENGINE_NOT_AVAILABLE',
          descriptor?.availability.status === 'unavailable'
            ? descriptor.availability.reason
            : 'cad.edit.step is not registered',
        ),
      );
      return;
    }

    const inputViolation = checkInputSize(descriptor.limits, measureInputBytes(engineBody));
    if (inputViolation) {
      sendError(
        res,
        413,
        makeCadError('RESOURCE_LIMIT_EXCEEDED', inputViolation.message, {
          ...inputViolation.details,
          budget: describeBudget(descriptor.limits),
        }),
      );
      return;
    }

    const engineVersion: string = descriptor.availability.engineVersion;

    const accepted = submitJob({
      capabilityId: 'cad.edit.step',
      engineName: LEGACY_ENGINE.name,
      engineVersion: engineVersion,
      engineLicense: LEGACY_ENGINE.license,
      invocation: LEGACY_ENGINE.invocation,
      input: engineBody,
      executor: async (_record, report) => {
        report({ stage: 'authoring', percent: 20 });
        const deadlineMs = engineDeadlineMs(descriptor.limits);
        const payload = await timedEngineCall('cad.edit.step', deadlineMs, () =>
          callLegacyBridge(
            '/edit',
            {
              baseModel: {
                generatedModelId: body.baseModelId,
                editInstruction: body.instruction,
              },
              ...(typeof engineBody.llm === 'object' && engineBody.llm !== null
                ? { llm: engineBody.llm }
                : {}),
              ...(Array.isArray(engineBody.llmCandidates)
                ? { llmCandidates: engineBody.llmCandidates }
                : {}),
            },
            deadlineMs,
          ),
        );
        report({ stage: 'meshing', percent: 80 });
        const outputs = await toArtifactRefs(payload);
        if (outputs.length === 0) {
          throw new Error('legacy bridge produced no convertible artifact');
        }
        const outputViolation = checkOutputSize(descriptor.limits, outputs);
        if (outputViolation) throw outputViolation;
        return {
          outputs,
          engine: {
            name: LEGACY_ENGINE.name,
            version: engineVersion,
            license: LEGACY_ENGINE.license,
            invocation: LEGACY_ENGINE.invocation,
          } satisfies EngineIdentity,
          // The legacy model document is forwarded verbatim: the adapter narrows
          // it only for artifact extraction, and rebuilding it here would drop
          // every field the caller needs to re-edit the part.
          ...(payload.model
            ? { document: payload.model as unknown as Record<string, unknown> }
            : {}),
        };
      },
    });

    res.status(202).json(accepted);
  });

  router.get('/jobs/:jobId', (req: Request, res: Response) => {
    const record = getJob(req.params.jobId);
    if (!record) {
      sendError(res, 404, makeCadError('JOB_NOT_FOUND', `unknown job ${req.params.jobId}`));
      return;
    }
    res.json(record);
  });

  router.post('/jobs/:jobId/cancel', (req: Request, res: Response) => {
    const record = cancelJob(req.params.jobId);
    if (!record) {
      sendError(res, 404, makeCadError('JOB_NOT_FOUND', `unknown job ${req.params.jobId}`));
      return;
    }
    res.json(record);
  });

  router.get('/artifacts/:sha256', async (req: Request, res: Response) => {
    const sha256 = req.params.sha256;
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      sendError(res, 400, makeCadError('INVALID_REQUEST', 'sha256 must be 64 lowercase hex'));
      return;
    }

    const ref = findArtifact(sha256);
    // Inline payloads travel inside the job record; everything else lives in the
    // content-addressed store. Both are served from this one URL shape, so the
    // caller never branches on transport.
    let bytes: Buffer | null = null;
    let mediaType = 'application/octet-stream';

    if (ref !== null && ref.location.transport === 'inline') {
      bytes = Buffer.from(ref.location.bytes, 'base64');
      mediaType = ref.mediaType;
    } else {
      const stored = await getArtifactStore().read(sha256);
      if (stored !== null) {
        // A store hit stays authoritative after the owning job is evicted;
        // that is what makes the payload durable rather than job-scoped.
        bytes = stored.bytes;
        mediaType = stored.mediaType;
      } else if (ref !== null && ref.location.transport === 'local') {
        bytes = await readFile(ref.location.path).catch(() => null);
        if (bytes !== null) mediaType = ref.mediaType;
      }
    }

    if (bytes === null) {
      sendError(res, 404, makeCadError('ARTIFACT_GONE', 'artifact not retained'));
      return;
    }

    res.setHeader('content-type', mediaType);
    res.setHeader('content-length', String(bytes.byteLength));
    res.setHeader('x-artifact-sha256', sha256);
    res.setHeader('cache-control', 'private, max-age=300');
    res.send(bytes);
  });

  return router;
}
