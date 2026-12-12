/**
 * Pre-repair cost estimate — what the repair will cost in print time,
 * material volume and geometric risk, before anything is mutated.
 *
 * Why this exists: the repair buttons used to be a leap of faith. A user was
 * asked to accept an irreversible geometry change with no statement of what it
 * would do to print time, and the only number available afterwards was a
 * post-hoc diff. This module produces the *before* half of that conversation.
 *
 * ── Honesty contract (the reason this file is strict) ──────────────────────
 * Every number here is derived from a measurement the analysis pipeline
 * already made, and the derivation is named in `assumptions`. When an input is
 * missing we return `null` and let the caller say "cannot estimate" — an
 * invented minutes-delta would be worse than no estimate, because it would be
 * indistinguishable from a measured one in the confirm dialog.
 *
 * Derivation, in full:
 *   1. A solid offset by δ moves every surface outward by δ, so the enclosed
 *      volume grows to first order by `surfaceArea × δ`. Self-intersections,
 *      edge rounding and concavity fill-in are ignored, so this slightly
 *      OVER-estimates the gain (it never under-counts the added material).
 *   2. `thicken` offsets the whole shell; `wasm-thin-wall` offsets only the
 *      thin regions, so its growth is scaled by the measured `thinWallRatio`
 *      and is an upper bound (local offset can also fail to reach every
 *      vertex the sampler flagged).
 *   3. `estimatePrintTime` is volume-proportional plus an overhang penalty and
 *      a fixed overhead. We scale only the volume term, i.e.
 *      `minutesDelta = T0 × (ΔV / V0)`, which again leans high, never low.
 *   4. `bridge-repair` (pymeshfix hole closing) has no measured basis: the
 *      area of the open boundary is not in the analysis, only its edge count.
 *      We therefore report no minutes/volume delta for it at all.
 *
 * Confidence is reported as a low/medium/high band, never a percentage: this is
 * a first-order estimate and must not be presented with the authority of a
 * measurement. The band counts which named supports the run actually has.
 */

import type { MetricsResult, PrintTimeResult, UnifiedAnalysis } from '@/analysis/types';
import { formatAreaMm2, formatLengthMm } from '@/lib/metricFormat';

export type RepairOptionKind = 'bridge-repair' | 'wasm-thin-wall' | 'thicken';

/** Minimal description of a repair, sufficient to estimate its cost. */
export interface RepairOptionSpec {
  kind: RepairOptionKind;
  /**
   * Per-surface growth in mm for offset-based options (`thicken`,
   * `wasm-thin-wall`). Ignored for `bridge-repair`. A wall gains `2 × deltaMm`.
   */
  deltaMm?: number | null;
}

/** Why a numeric estimate is missing. Rendered as user-facing prose. */
export type RepairEstimateGapCode =
  | 'no_analysis'
  | 'no_metrics'
  | 'no_offset_delta'
  | 'no_surface_area'
  | 'unreliable_volume'
  | 'no_print_time'
  | 'no_wall_measurement'
  | 'no_geometric_basis';

/** A named derivation step. `code` is localized by the caller. */
export type RepairAssumptionCode =
  | 'surface_offset_volume'
  | 'thin_fraction_scaled'
  | 'local_offset_upper_bound'
  | 'volume_proportional_time'
  | 'slicer_backed_time'
  | 'overhead_ignored'
  | 'hole_area_unknown'
  | 'wall_gain_two_delta';

export interface RepairAssumption {
  code: RepairAssumptionCode;
  params?: Record<string, number | string>;
}

export type RepairRiskLevel = 'low' | 'medium' | 'high' | 'unknown';

/**
 * How much weight the estimate deserves, stated as a band rather than a number.
 *
 * It used to be `confidence: number`, computed as 0.45 plus a few ±0.1 nudges
 * and rendered as a bare percentage. Two real dialogs on the same part showed
 * `35%` both times, which is the giveaway: the percentage was a heuristic
 * constant dressed up as a measurement, and a reader cannot tell a 35% estimate
 * from a 35%-accurate one. A band is the honest resolution of that heuristic.
 * Deliberately NOT modelled per pass — a repair that has already run once is not
 * "more confident", it is just more familiar.
 */
export type RepairEstimateConfidence = 'low' | 'medium' | 'high';

export interface RepairEstimate {
  /** Baseline print time the delta is relative to (minutes), when known. */
  minutesBefore: number | null;
  /** Extra print minutes. Positive = longer print. */
  minutesDelta: number | null;
  /** Percent change in material volume. Positive = more material. */
  volumeDeltaPct: number | null;
  riskLevel: RepairRiskLevel;
  /** Band, not a number: an inference, not a measurement. */
  confidenceLevel: RepairEstimateConfidence;
  assumptions: RepairAssumption[];
  /** Inputs that were missing; non-empty means part of the estimate is null. */
  gaps: RepairEstimateGapCode[];
}

/**
 * Map the inputs that survived to a band.
 *
 * Counting which supports are present is more defensible than summing weights:
 * each term is a named fact about the run (reliable volume, a measured minutes
 * delta, a slicer-backed time, an offset that matches the mechanism) and the
 * band says how many of them hold. No term depends on how many passes have run.
 */
const CONFIDENCE_SUPPORTS = 4;

function confidenceFromSupports(supports: number): RepairEstimateConfidence {
  if (supports >= 3) return 'high';
  if (supports === 2) return 'medium';
  return 'low';
}

function metricsOf(analysis: UnifiedAnalysis | null | undefined): MetricsResult | null {
  const result = analysis?.metrics?.result;
  if (!result) return null;
  return result;
}

function printTimeOf(analysis: UnifiedAnalysis | null | undefined): PrintTimeResult | null {
  const result = analysis?.printTime?.result;
  if (!result) return null;
  return result;
}

function positive(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function finite(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value;
}

/** Booleans become 1/0 so the diff table can subtract them. */
export function boolToNumber(value: boolean | null | undefined): number | null {
  if (typeof value !== 'boolean') return null;
  return value ? 1 : 0;
}

/**
 * The first input that blocks the estimate entirely, or `null` when at least a
 * partial estimate can be produced. Exposed so the dialog can explain *why* it
 * shows "cannot estimate" instead of a number.
 */
export function explainRepairEstimateGap(
  analysis: UnifiedAnalysis | null | undefined,
  option: RepairOptionSpec,
): RepairEstimateGapCode | null {
  if (!analysis) return 'no_analysis';
  const metrics = metricsOf(analysis);
  if (!metrics) return 'no_metrics';

  if (option.kind === 'bridge-repair') {
    // No measurement of the open-boundary area exists, so nothing numeric can
    // be claimed. Only a complete absence of analysis blocks us further.
    return null;
  }

  const delta = positive(option.deltaMm);
  if (delta === null) return 'no_offset_delta';
  if (positive(metrics.surfaceAreaMm2) === null) return 'no_surface_area';
  return null;
}

/**
 * Estimate the cost of applying `option` to `analysis`.
 *
 * Returns `null` when nothing numeric can be derived (no analysis, no metrics,
 * or an offset option without a usable delta / surface area). A non-null result
 * may still carry `null` fields — `gaps` says which ones and why.
 */
export function estimateRepairCost(
  analysis: UnifiedAnalysis | null | undefined,
  option: RepairOptionSpec,
): RepairEstimate | null {
  if (explainRepairEstimateGap(analysis, option) !== null) return null;

  const metrics = metricsOf(analysis)!;
  const print = printTimeOf(analysis);
  const gaps: RepairEstimateGapCode[] = [];
  const assumptions: RepairAssumption[] = [];

  const minWall = finite(metrics.minWallThicknessMm);
  const volume = positive(metrics.meshVolumeMm3);
  const volumeReliable = metrics.volumeReliable === true;
  const area = positive(metrics.surfaceAreaMm2);

  if (option.kind === 'bridge-repair') {
    // Deliberately no minutes/volume delta: the material added at the holes is
    // not measurable from the analysis. Risk is reported as 'unknown' too,
    // because the same missing area is what would size the risk.
    assumptions.push({
      code: 'hole_area_unknown',
      params: { boundary: finite(analysis!.topology?.result?.boundaryEdgeCount) ?? 0 },
    });
    if (minWall === null) gaps.push('no_wall_measurement');
    if (!volumeReliable) gaps.push('unreliable_volume');
    gaps.push('no_geometric_basis');
    return {
      minutesBefore: finite(print?.estimatedPrintTimeMinutes),
      minutesDelta: null,
      volumeDeltaPct: null,
      riskLevel: 'unknown',
      // No measured basis at all: the lowest band, not a small percentage.
      confidenceLevel: 'low',
      assumptions,
      gaps,
    };
  }

  const delta = positive(option.deltaMm)!;
  let growthArea = area!;
  if (option.kind === 'wasm-thin-wall') {
    const thinRatio = finite(metrics.thinWallRatio);
    if (thinRatio === null || thinRatio <= 0) {
      // "No measured thin regions" makes the local offset a no-op, and scaling
      // by an unknown fraction would be invention. Treat as no basis.
      return null;
    }
    growthArea = area! * Math.min(1, thinRatio);
    // The share is a percentage of the surface, not a count: rendered as
    // `1.000` it collapsed to `1` and read as "1 of the surface" (one face).
    assumptions.push({ code: 'thin_fraction_scaled', params: { ratio: `${Math.round(thinRatio * 100)}%` } });
    assumptions.push({ code: 'local_offset_upper_bound' });
  } else {
    // Both numbers are interpolated into a sentence, so they are rounded at the
    // source: `832 mm² × 0.19999999701976778 mm` is what the raw doubles read
    // as, and it makes a correct estimate look like a bug.
    assumptions.push({
      code: 'surface_offset_volume',
      params: { areaMm2: Number(formatAreaMm2(area)), deltaMm: Number(formatLengthMm(delta)) },
    });
  }

  assumptions.push({ code: 'wall_gain_two_delta', params: { gainMm: Number(formatLengthMm(delta * 2)) } });

  // ΔV ≈ A · δ (see header). Same first-order model for both offset kinds.
  const volumeDeltaMm3 = growthArea * delta;
  let volumeDeltaPct: number | null = null;
  if (volume !== null && volumeReliable) {
    volumeDeltaPct = Number(((volumeDeltaMm3 / volume) * 100).toFixed(2));
  } else {
    gaps.push('unreliable_volume');
  }

  const minutesBefore = finite(print?.estimatedPrintTimeMinutes);
  let minutesDelta: number | null = null;
  if (minutesBefore !== null && minutesBefore > 0 && volume !== null && volumeReliable) {
    minutesDelta = Number(((minutesBefore * volumeDeltaMm3) / volume).toFixed(1));
    if (print?.source === 'slicer') {
      assumptions.push({ code: 'slicer_backed_time', params: { slicerId: print.slicerId ?? 'slicer' } });
    } else {
      assumptions.push({ code: 'volume_proportional_time' });
      assumptions.push({ code: 'overhead_ignored' });
    }
  } else {
    gaps.push('no_print_time');
  }

  let riskLevel: RepairRiskLevel = 'unknown';
  if (minWall !== null && minWall > 0) {
    const ratio = delta / minWall;
    riskLevel = ratio >= 0.5 ? 'high' : ratio >= 0.25 ? 'medium' : 'low';
    // A part that grows by more than 15% of its material is a different part,
    // even if the wall ratio looked mild.
    if (volumeDeltaPct !== null && volumeDeltaPct > 15) {
      riskLevel = riskLevel === 'low' ? 'medium' : 'high';
    }
  } else {
    gaps.push('no_wall_measurement');
  }

  // Confidence band: count the named supports that actually hold, then read the
  // band off that count. Surface area plus a reliable volume are what make the
  // volume derivation first-order meaningful; a measured minutes delta and a
  // slicer-backed time are what make the time derivation checkable rather than
  // inferred; a full-shell offset is the case the derivation was written for,
  // while a local thin-wall offset can miss vertices.
  let supports = 0;
  if (volumeReliable) supports += 1;
  if (minutesDelta !== null) supports += 1;
  if (print?.source === 'slicer') supports += 1;
  if (option.kind !== 'wasm-thin-wall') supports += 1;
  const confidenceLevel = confidenceFromSupports(Math.min(CONFIDENCE_SUPPORTS, supports));

  return {
    minutesBefore,
    minutesDelta,
    volumeDeltaPct,
    riskLevel,
    confidenceLevel,
    assumptions,
    gaps,
  };
}

/**
 * True when the estimate exists but carries no usable number — the dialog must
 * say "cannot estimate" rather than render a placeholder that reads as zero.
 */
export function isEmptyEstimate(estimate: RepairEstimate | null): boolean {
  return estimate === null || (estimate.minutesDelta === null && estimate.volumeDeltaPct === null);
}
