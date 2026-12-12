/**
 * Tiered repair flow — extracted from Home.tsx (Agent Contract rule 4).
 *
 * Tier 1: server bridge (pymeshfix, closes holes). Tier 2: browser WASM
 * thin-wall offset (manifold solid offset, with a normal-offset fallback).
 * Tier 3: honest stop. Any measured regression discards the repair; a
 * fallback is never trusted without the same re-measurement gate.
 *
 * Rule 5 exception (explicit): Home keeps a tiny ref-mirror of the
 * counterfactual suggestions because the handler is declared before the memo.
 * The mirror is 3 lines + 1 effect and is the only Home-side repair code left.
 */
import * as THREE from 'three';
import { fromThreeBufferGeometry } from '@/analysis';
import { analyzeWithTelemetry } from './analysisProfiling';
import type { UnifiedAnalysis } from '@/analysis/types';
import type { PipelineOptions } from '@/analysis/pipeline';
import type { GeometrySuggestion } from '@/components/causality/counterfactualEngine';
import { processMesh } from './meshProcessClient';
import { applyRepairWithMethodAsync, type RepairMethod } from './meshRepair';
import { geometryToStl } from './meshOps';
import { parseSTL } from './stlParser';
import { classifyBridgeError, pickWasmSuggestion } from './repairTiers';
import { verifyRepair, type RepairVerification } from './repairVerification';

export interface RepairOutcome {
  /** Geometry to commit. On a rejected repair this is the ORIGINAL geometry. */
  geometry: THREE.BufferGeometry;
  /** Analysis matching the returned geometry (original when rejected). */
  analysis: UnifiedAnalysis;
  note: string;
  accepted: boolean;
  verification: RepairVerification;
  tier: 'server' | 'wasm';
  /** Which WASM implementation produced the candidate; null for server tier. */
  repairMethod: RepairMethod | null;
}

/**
 * Stages a repair passes through, in the order they are reached.
 *
 * Reported to the caller so the UI can show what is happening instead of a
 * spinner: a bridge repair is a server round-trip plus a full re-analysis, and
 * on a large mesh that is exactly the moment a user decides the app has hung.
 */
export type RepairProgressStage =
  | 'bridge_repair'
  | 'bridge_verify'
  | 'wasm_repair'
  | 'wasm_verify'
  | 'accepted'
  | 'rejected';

export interface RepairProgressEvent {
  stage: RepairProgressStage;
  /** Which tier produced it — 'server' for the bridge, 'wasm' for the fallback. */
  task: 'server' | 'wasm';
  /**
   * 1-based sequence number. The caller can render arrival order without
   * depending on which stages a given model happens to hit.
   */
  step: number;
  /**
   * How the geometry was actually offset: `'solid-offset'` when the bridge ran
   * the offset server-side, `'manifold-offset'` / `'normal-fallback'` when the
   * in-browser thickener did. A consumer that labels a stage by its tier alone
   * would call a bridge offset a WASM one, or the reverse.
   */
  method?: RepairProgressMethod;
  /**
   * Set when the run dropped a tier: the bridge was absent or refused, so the
   * work continued in-browser. Without this the two tiers are indistinguishable
   * in the progress list and the user cannot tell what actually ran.
   */
  fallback?: 'bridge-absent' | 'bridge-rejected';
}

export type RepairProgressHandler = (event: RepairProgressEvent) => void;

/**
 * Every way a repair can move geometry, as reported to the progress list. The
 * bridge offsets the solid server-side; the in-browser tiers use manifold
 * offset or a normal fallback. Stage labels are chosen from this, never guessed
 * from the tier.
 */
export type RepairProgressMethod = RepairMethod | 'solid-offset';

/**
 * The only reason this flow reaches the WASM branch: `classifyBridgeError` has
 * already returned 'bridge-absent' here (a bridge that is present but refuses
 * the mesh rethrows and never arrives). Stated once so the progress list can
 * say *why* the in-browser path ran instead of silently renaming the stage.
 */
const BRIDGE_FALLBACK_REASON = 'bridge-absent' as const;

function rejected(
  original: THREE.BufferGeometry,
  before: UnifiedAnalysis,
  verification: RepairVerification,
  tier: RepairOutcome['tier'],
  repairMethod: RepairMethod | null = null,
): RepairOutcome {
  return {
    geometry: original,
    analysis: before,
    note: verification.summary,
    accepted: false,
    verification,
    tier,
    repairMethod,
  };
}

export async function runTieredRepair(
  geometry: THREE.BufferGeometry,
  fileName: string,
  material: PipelineOptions['material'],
  suggestions: GeometrySuggestion[],
  beforeAnalysis: UnifiedAnalysis,
  /**
   * Optional. Observes stages as they are reached; never changes the outcome,
   * and a throwing handler cannot abort the repair (see `emit`).
   */
  onProgress?: RepairProgressHandler,
  /**
   * Optional. Aborts between stages — never mid-operation, because a half-
   * applied mesh operation is worse than a wait. `AbortError` propagates to
   * the caller untouched.
   */
  signal?: AbortSignal,
): Promise<RepairOutcome> {
  const analyze = (geo: THREE.BufferGeometry) =>
    analyzeWithTelemetry(fromThreeBufferGeometry(geo), { fileName, material });

  let step = 0;
  const emit = (
    stage: RepairProgressStage,
    task: RepairProgressEvent['task'],
    extra?: Pick<RepairProgressEvent, 'method' | 'fallback'>,
  ): void => {
    step += 1;
    if (!onProgress) return;
    try {
      onProgress({ stage, task, step, ...extra });
    } catch {
      // A UI callback must never decide whether a mesh gets repaired; a broken
      // listener is a rendering problem, not a repair failure.
    }
  };
  const checkAborted = (): void => {
    signal?.throwIfAborted();
  };

  try {
    checkAborted();
    emit('bridge_repair', 'server', { method: 'solid-offset' });
    const result = await processMesh(geometryToStl(geometry), {});
    const processed = parseSTL(result.stlBytes);
    processed.computeVertexNormals();
    processed.computeBoundingBox();
    const d = result.diagnostics;
    checkAborted();
    emit('bridge_verify', 'server', { method: 'solid-offset' });
    const analysis = await analyze(processed);
    const verification = verifyRepair(beforeAnalysis, analysis);
    if (!verification.accepted) {
      emit('rejected', 'server');
      return rejected(geometry, beforeAnalysis, verification, 'server');
    }
    emit('accepted', 'server');
    const baseNote = d.repaired
      ? `repaired to watertight · ${d.bodyCount ?? 1} bodies`
      : d.watertight
        ? `mesh OK · ${d.bodyCount ?? 1} bodies`
        : 'processed · repair unavailable';
    return {
      geometry: processed,
      analysis,
      note: `${baseNote} · ${verification.summary}`,
      accepted: true,
      verification,
      tier: 'server',
      repairMethod: null,
    };
  } catch (err) {
    if (classifyBridgeError(err) !== 'bridge-absent') throw err;
    const sug = pickWasmSuggestion(suggestions);
    if (!sug) {
      throw new Error(
        'bridge unavailable here — thin-wall-only WASM found nothing to apply; open shells need desktop/server repair',
      );
    }
    const { geometry: repaired, method } = await (async () => {
      checkAborted();
      emit('wasm_repair', 'wasm', { fallback: BRIDGE_FALLBACK_REASON });
      return applyRepairWithMethodAsync(geometry, sug);
    })();
    checkAborted();
    emit('wasm_verify', 'wasm', { method, fallback: BRIDGE_FALLBACK_REASON });
    const analysis = await analyze(repaired);
    const verification = verifyRepair(beforeAnalysis, analysis);
    if (!verification.accepted) {
      emit('rejected', 'wasm');
      return rejected(geometry, beforeAnalysis, verification, 'wasm', method);
    }
    emit('accepted', 'wasm');
    const methodLabel = method === 'manifold-offset' ? 'manifold offset' : 'normal fallback';
    return {
      geometry: repaired,
      analysis,
      note: `wasm thin-wall repair applied (${methodLabel}) · ${verification.summary}`,
      accepted: true,
      verification,
      tier: 'wasm',
      repairMethod: method,
    };
  }
}
