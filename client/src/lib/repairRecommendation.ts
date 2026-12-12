/**
 * Repair ranking — turn "this part has defects" into an ordered, explainable
 * list of repairs, so the first button a user sees is the one most likely to
 * work for *this* model rather than the one that happens to be first in the
 * template.
 *
 * Why this is a separate module from the estimate: ranking is a judgment about
 * which defect matters, and the estimate is a number about what a repair costs.
 * Keeping them apart lets the dialog show "why this one" next to "what it
 * costs", and lets a test pin the judgment without constructing print times.
 *
 * Rules (deliberate, and testable):
 *  - Only defects the analysis actually measured produce candidates. A model
 *    with no measured defects gets an empty list, not a generic "repair"
 *    button — a repair that fixes nothing is a mutation with no upside.
 *  - A hard defect (open shell / non-manifold edges) outranks a soft one (thin
 *    wall), because the bridge repair is a prerequisite for a solid offset:
 *    manifold cannot offset an open shell, so recommending thicken first would
 *    hand the user a failure.
 *  - The recommendation is the head of the sorted list, so "recommended" and
 *    "first" can never disagree.
 *  - Every rationale names the failing metric and its measured value, so the
 *    user can check the claim against the analysis instead of trusting it.
 */

import type { UnifiedAnalysis } from '@/analysis/types';
import { DEFAULT_ANALYSIS_THRESHOLDS } from '@/analysis/thresholds';
import type { GeometrySuggestion } from '@/components/causality/counterfactualEngine';
import {
  estimateRepairCost,
  type RepairEstimate,
  type RepairEstimateConfidence,
  type RepairOptionKind,
} from './repairEstimate';

export type RepairOptionTier = 'server' | 'wasm';

/** The metric an option is expected to move. */
export type RepairTargetMetric =
  | 'watertight'
  | 'nonManifold'
  | 'boundary'
  | 'holes'
  | 'minWall'
  | 'p5Wall';

export type RepairRationaleCode =
  | 'closes_open_shell'
  | 'removes_non_manifold_edges'
  | 'raises_min_wall'
  | 'wasm_local_thicken';

export interface RepairExpectedDelta {
  metric: RepairTargetMetric;
  /** Measured value before the repair. */
  before: number | null;
  /**
   * What we expect the metric to read afterwards. This is a promise about the
   * mechanism, not a measurement — the caller re-analyses to confirm it.
   */
  expected: number | null;
  /** `deterministic` only where the mechanism makes the outcome arithmetic. */
  reliability: 'deterministic' | 'best_effort';
}

export interface RepairOption {
  /** Stable id — React key, log line, and the value the dialog applies by. */
  id: string;
  kind: RepairOptionKind;
  tier: RepairOptionTier;
  /** i18n key for the option's short name. */
  labelKey: string;
  recommended: boolean;
  /**
   * 0..1 — how much of the failing metric this option addresses. Used for
   * ordering only; it is a design weight, not a prediction of success.
   */
  severity: number;
  addresses: RepairTargetMetric[];
  expectedDelta: RepairExpectedDelta | null;
  /** `null` when no honest number exists (see repairEstimate). */
  costEstimate: RepairEstimate | null;
  rationale: { code: RepairRationaleCode; params: Record<string, string | number> };
  /** Per-surface growth for offset options; null for bridge repair. */
  deltaMm: number | null;
  /** The counterfactual suggestion this was built from, when applicable. */
  suggestionId: string | null;
}

/** Same floor and cap as `autoThicken.thickenDeltaMm` (kept local: that module
 *  pulls in the manifold WASM loader, which must not be loadable from here). */
const MIN_USEFUL_DELTA_MM = 0.02;
const MAX_DELTA_MM = 2;

function halfOffsetMm(minWallMm: number, targetMm: number): number | null {
  const delta = (targetMm - minWallMm) / 2;
  if (!Number.isFinite(delta) || delta <= MIN_USEFUL_DELTA_MM) return null;
  return Math.min(delta, MAX_DELTA_MM);
}

function num(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function round(value: number, digits = 2): number {
  return Number(value.toFixed(digits));
}

/** The wall target this analysis was judged against. */
export function targetWallMmOf(analysis: UnifiedAnalysis | null | undefined): number {
  return (
    analysis?.effectiveThresholds?.wallThickness?.thinWallMm ??
    DEFAULT_ANALYSIS_THRESHOLDS.wallThickness.thinWallMm
  );
}

export interface RankRepairOptionsHooks {
  /** Override the wall target (tests, print-settings previews). */
  targetWallMm?: number;
}

/**
 * Rank the repairs worth offering for `analysis`.
 *
 * Returns `[]` when nothing measured is wrong — an empty list is the signal
 * that no confirm dialog should be shown at all.
 */
export function rankRepairOptions(
  analysis: UnifiedAnalysis | null | undefined,
  suggestions: GeometrySuggestion[] = [],
  hooks: RankRepairOptionsHooks = {},
): RepairOption[] {
  if (!analysis) return [];

  const topology = analysis.topology?.result ?? null;
  const validation = analysis.validation?.result ?? null;
  const metrics = analysis.metrics?.result ?? null;

  const isWatertight = validation?.isWatertight ?? null;
  const holeCount = num(validation?.holeCount);
  const boundaryCount = num(topology?.boundaryEdgeCount) ?? num(validation?.boundaryEdgeCount);
  const nonManifoldCount = num(topology?.nonManifoldEdgeCount);
  const minWall = num(metrics?.minWallThicknessMm);
  const p5Wall = num(metrics?.p5WallThicknessMm);
  const targetWallMm = hooks.targetWallMm ?? targetWallMmOf(analysis);

  const openShell =
    isWatertight === false || (boundaryCount ?? 0) > 0 || (holeCount ?? 0) > 0;
  const nonManifold = (nonManifoldCount ?? 0) > 0;

  const options: RepairOption[] = [];

  // ── Bridge repair: the only mechanism that can close an open shell ────────
  if (openShell || nonManifold) {
    const addresses: RepairTargetMetric[] = [];
    if (isWatertight === false) addresses.push('watertight');
    if ((boundaryCount ?? 0) > 0) addresses.push('boundary');
    if ((holeCount ?? 0) > 0) addresses.push('holes');
    if (nonManifold) addresses.push('nonManifold');

    const primary: RepairTargetMetric = addresses[0] ?? 'watertight';
    const expected: RepairExpectedDelta = {
      metric: primary,
      before:
        primary === 'watertight'
          ? 0
          : primary === 'holes'
            ? holeCount
            : primary === 'nonManifold'
              ? nonManifoldCount
              : boundaryCount,
      expected: primary === 'watertight' ? 1 : 0,
      reliability: 'best_effort',
    };

    options.push({
      id: 'bridge-repair',
      kind: 'bridge-repair',
      tier: 'server',
      labelKey: 'repairOptionBridge',
      recommended: false,
      // A non-watertight mesh is the strongest defect: every measurement taken
      // on it (volume, wall sampling) is suspect, so it must be fixed first.
      severity: isWatertight === false ? 1 : nonManifold ? 0.7 : 0.5,
      addresses,
      expectedDelta: expected,
      costEstimate: estimateRepairCost(analysis, { kind: 'bridge-repair' }),
      rationale: {
        code: openShell ? 'closes_open_shell' : 'removes_non_manifold_edges',
        params: {
          boundary: boundaryCount ?? 0,
          nonManifold: nonManifoldCount ?? 0,
          holes: holeCount ?? 0,
        },
      },
      deltaMm: null,
      suggestionId: null,
    });
  }

  // ── Thin wall: solid offset (server-grade engine, runs in-browser) ────────
  if (minWall !== null && minWall < targetWallMm) {
    const deltaMm = halfOffsetMm(minWall, targetWallMm);
    if (deltaMm !== null) {
      options.push({
        id: 'thicken',
        kind: 'thicken',
        tier: 'wasm',
        labelKey: 'repairOptionThicken',
        recommended: false,
        severity: 0.8,
        addresses: ['minWall'],
        expectedDelta: {
          metric: 'minWall',
          before: round(minWall),
          expected: round(minWall + deltaMm * 2),
          // A solid offset adds 2·delta per wall by construction, but the
          // re-measurement is what decides — a local fallback can move the
          // wrong vertices on an inconsistent mesh.
          reliability: 'best_effort',
        },
        costEstimate: estimateRepairCost(analysis, { kind: 'thicken', deltaMm }),
        rationale: {
          code: 'raises_min_wall',
          params: { from: round(minWall), target: round(targetWallMm) },
        },
        deltaMm: round(deltaMm),
        suggestionId: null,
      });
    }
  }

  // ── WASM local offset, only when the counterfactual engine localised it ───
  const wasmSuggestions = suggestions.filter(
    (s) => s.type === 'thicken_wall' && s.affectedPositions.length > 0,
  );
  if (wasmSuggestions.length > 0) {
    const best = [...wasmSuggestions].sort(
      (a, b) => b.riskReduction - a.riskReduction || b.confidence - a.confidence,
    )[0];
    const base = minWall !== null ? minWall : p5Wall;
    const deltaMm = base !== null ? halfOffsetMm(base, targetWallMm) : null;
    if (deltaMm !== null) {
      // Count and share must be two readings of one measurement. The dialog used
      // to print the suggestion's region count next to `thinWallRatio`, so a
      // 12-face plate read "9 thin regions localized" beside "33% of the
      // surface" — nine regions occupying four faces. `thinWallCount` and
      // `thinWallRatio` come from the same wall-thickness sample set.
      const thinRatio = num(metrics?.thinWallRatio) ?? 0;
      const sampleCount = Array.isArray(metrics?.wallThicknessSamples)
        ? metrics!.wallThicknessSamples.length
        : 0;
      const thinCount = num(metrics?.thinWallCount) ?? Math.round(thinRatio * sampleCount);
      options.push({
        id: 'wasm-thin-wall',
        kind: 'wasm-thin-wall',
        tier: 'wasm',
        labelKey: 'repairOptionWasm',
        recommended: false,
        severity: Math.max(0, Math.min(1, best.riskReduction)),
        addresses: ['minWall'],
        expectedDelta: {
          metric: 'minWall',
          before: base === null ? null : round(base),
          expected: base === null ? null : round(base + deltaMm * 2),
          reliability: 'best_effort',
        },
        costEstimate: estimateRepairCost(analysis, { kind: 'wasm-thin-wall', deltaMm }),
        rationale: {
          code: 'wasm_local_thicken',
          params: {
            thin: thinCount,
            total: sampleCount,
            ratio: `${Math.round(thinRatio * 100)}%`,
            from: base === null ? '?' : round(base),
            target: round(targetWallMm),
          },
        },
        deltaMm: round(deltaMm),
        suggestionId: best.id,
      });
    }
  }

  if (options.length === 0) return [];

  const scored = options.map((option) => ({ option, score: scoreOf(option) }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Ties: the server bridge is the stronger mechanism (real hole filling),
    // then alphabetical id keeps the order stable across renders.
    if (a.option.tier !== b.option.tier) return a.option.tier === 'server' ? -1 : 1;
    return a.option.id.localeCompare(b.option.id);
  });

  return scored.map(({ option }, index) => ({ ...option, recommended: index === 0 }));
}

/**
 * Ordering weight. Severity dominates (which defect matters), then the
 * estimate's own confidence, minus a penalty for a repair that changes the
 * part a lot. Kept transparent on purpose: a ranking nobody can recompute by
 * hand is a ranking nobody can argue with.
 */
const CONFIDENCE_WEIGHT: Record<RepairEstimateConfidence, number> = {
  high: 0.6,
  medium: 0.4,
  low: 0.2,
};

function scoreOf(option: RepairOption): number {
  const estimate = option.costEstimate;
  let score = option.severity * 2;
  if (estimate) {
    score -= estimate.riskLevel === 'high' ? 0.4 : estimate.riskLevel === 'medium' ? 0.2 : 0;
    // The band is what the dialog shows, so it is what the ranking uses: a
    // weight derived from a private percentage would let the ordering disagree
    // with the stated confidence.
    score += CONFIDENCE_WEIGHT[estimate.confidenceLevel] * 0.3;
  }
  // An option that cannot reach the target at all (measured wall still below
  // target after the arithmetic gain) loses a notch.
  const delta = option.expectedDelta;
  if (delta && delta.expected !== null && delta.metric === 'minWall' && delta.before !== null) {
    if (delta.expected < delta.before) score -= 0.5;
  }
  return round(score, 4);
}
