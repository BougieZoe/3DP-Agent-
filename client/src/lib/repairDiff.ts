/**
 * Before/after diff rows for a repair — the data half of the failure report.
 *
 * The verification gate already decides *whether* a repair is accepted; this
 * module decides what the user gets to see about it. Two things matter:
 *
 *  1. Every metric the gate looked at gets a row, including the ones that did
 *     not change. Hiding unchanged rows makes a one-row table look like the
 *     only evidence there is.
 *  2. A delta is only shown when the two analyses are comparable. Two verdicts
 *     taken under different policies (a different thin-wall threshold, a
 *     different policy version) are not the same measurement twice, and
 *     subtracting them produces a number that is wrong in the direction people
 *     act on. We suppress the delta and say why, rather than print a difference
 *     the policy does not support.
 */

import type { UnifiedAnalysis } from '@/analysis/types';
import type { RepairMetricsSnapshot, RepairVerification } from './repairVerification';

/** Identity a verdict was judged under. */
export type RepairComparability = 'comparable' | 'policy_mismatch' | 'policy_unknown';

export interface RepairPolicyIdentity {
  before: string | null;
  after: string | null;
}

export type RepairDiffMetric =
  | 'minWall'
  | 'p5Wall'
  | 'thinWallRatio'
  | 'watertight'
  | 'holes'
  | 'boundary'
  | 'nonManifold'
  | 'volume'
  | 'volumeReliable'
  | 'triangles'
  /**
   * Overhang faces beyond the print threshold. Integer count, and `faces` is
   * spelled out in the label rather than added as a unit so the row reads
   * "overhang faces  2  4  +2" without repeating the noun twice.
   */
  | 'overhangFaces';

export type RepairDiffStatus =
  | 'regression'
  | 'improvement'
  | 'unchanged'
  /** Changed, but the metric has no better/worse direction. */
  | 'neutral'
  | 'unknown';

export interface RepairDiffRow {
  metric: RepairDiffMetric;
  /** i18n key for the row label. */
  labelKey: string;
  /** `mm3` exists so the volume row can print `mm³` instead of a bare `mm`. */
  unit: 'mm' | 'mm3' | 'percent' | 'count' | 'boolean' | 'none';
  before: number | null;
  after: number | null;
  /** `after - before`; null when suppressed or not computable. */
  delta: number | null;
  status: RepairDiffStatus;
}

export interface RepairDiff {
  comparability: RepairComparability;
  /** False when the policy differs — the table must not show deltas. */
  deltasVisible: boolean;
  rows: RepairDiffRow[];
}

/**
 * Resolve what policy an analysis was judged under.
 *
 * Prefers an explicit `verdictPolicyVersion` when a record carries one; falls
 * back to a fingerprint of the thresholds the run actually used, because those
 * thresholds *are* the judgement: a run that judged walls against 1.6 mm and
 * one that judged against 0.8 mm cannot be subtracted from each other even if
 * both are "current". Returns null when neither is recorded, which is the
 * honest answer for legacy records.
 */
export function resolvePolicyIdentity(
  analysis: UnifiedAnalysis | null | undefined,
): string | null {
  if (!analysis) return null;
  const explicit = (analysis as { verdictPolicyVersion?: unknown }).verdictPolicyVersion;
  if (typeof explicit === 'string' && explicit.length > 0) return explicit;
  const thresholds = analysis.effectiveThresholds;
  if (!thresholds) return null;
  const wallMm = thresholds.wallThickness?.thinWallMm;
  const overhangDeg = thresholds.overhangThresholdDeg;
  if (typeof wallMm !== 'number' || typeof overhangDeg !== 'number') return null;
  return `thresholds:${wallMm}/${overhangDeg}`;
}

export function comparePolicy(identity: RepairPolicyIdentity): RepairComparability {
  const before = identity.before;
  const after = identity.after;
  if (!before || !after) return 'policy_unknown';
  return before === after ? 'comparable' : 'policy_mismatch';
}

/** Which metric each regression/improvement code is evidence about. */
const CODE_METRIC: Record<string, RepairDiffMetric> = {
  non_manifold_increased: 'nonManifold',
  non_manifold_reduced: 'nonManifold',
  boundary_increased: 'boundary',
  boundary_reduced: 'boundary',
  watertight_lost: 'watertight',
  watertight_gained: 'watertight',
  holes_increased: 'holes',
  holes_reduced: 'holes',
  min_wall_decreased: 'minWall',
  min_wall_increased: 'minWall',
  p5_wall_decreased: 'p5Wall',
  p5_wall_increased: 'p5Wall',
  volume_unreliable: 'volumeReliable',
  volume_reliability_gained: 'volumeReliable',
  volume_implausible: 'volume',
  empty_result: 'triangles',
  /* A wall that did not move is reported on the wall row, not swallowed. */
  no_measured_gain: 'p5Wall',
  result_not_watertight: 'watertight',
  /*
   * The row this table used to be missing. hollow-box-wall04mm.stl went 2 → 4
   * overhang faces on pass 2 (version history `overhang 4 +2`) while every row
   * here read green, so the panel kept recommending another pass on a part that
   * was getting harder to print. Overhang is advisory in the gate but must be
   * loud in the table.
   */
  overhang_increased: 'overhangFaces',
};

interface RowSpec {
  metric: RepairDiffMetric;
  labelKey: string;
  unit: RepairDiffRow['unit'];
  read: (snapshot: RepairMetricsSnapshot) => number | null;
  /** null = no better/worse direction (size metrics). */
  lowerIsBetter: boolean | null;
}

function boolToNumber(value: boolean | null | undefined): number | null {
  if (typeof value !== 'boolean') return null;
  return value ? 1 : 0;
}

function num(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const ROW_SPECS: RowSpec[] = [
  { metric: 'minWall', labelKey: 'repairDiffMinWall', unit: 'mm', read: (s) => num(s.minWallThicknessMm), lowerIsBetter: false },
  { metric: 'p5Wall', labelKey: 'repairDiffP5Wall', unit: 'mm', read: (s) => num(s.p5WallThicknessMm), lowerIsBetter: false },
  { metric: 'thinWallRatio', labelKey: 'repairDiffThinRatio', unit: 'percent', read: (s) => num(s.thinWallRatio), lowerIsBetter: true },
  { metric: 'watertight', labelKey: 'repairDiffWatertight', unit: 'boolean', read: (s) => boolToNumber(s.isWatertight), lowerIsBetter: false },
  { metric: 'holes', labelKey: 'repairDiffHoles', unit: 'count', read: (s) => num(s.holeCount), lowerIsBetter: true },
  { metric: 'boundary', labelKey: 'repairDiffBoundary', unit: 'count', read: (s) => num(s.boundaryEdgeCount), lowerIsBetter: true },
  { metric: 'nonManifold', labelKey: 'repairDiffNonManifold', unit: 'count', read: (s) => num(s.nonManifoldEdgeCount), lowerIsBetter: true },
  // Fewer overhang faces is the better direction (they are the ones that need
  // support). An offset grows every surface, so this row can move the wrong way
  // while the wall rows move the right way — which is exactly the trade the
  // table has to show, and exactly what went unreported on hollow-box.
  { metric: 'overhangFaces', labelKey: 'repairDiffOverhangFaces', unit: 'count', read: (s) => num(s.overhangFaceCount), lowerIsBetter: true },
  // Volume used to be `lowerIsBetter: null`, i.e. "no better direction", so the
  // one row that proves an offset actually added material rendered in neutral
  // grey (+558.66 mm³ and no colour). Every repair this app offers is additive
  // (solid offset, local thin-wall offset), so *more* volume is the change the
  // user asked for and a shrinking volume is the surprising outcome.
  { metric: 'volume', labelKey: 'repairDiffVolume', unit: 'mm3', read: (s) => num(s.volumeMm3), lowerIsBetter: false },
  { metric: 'volumeReliable', labelKey: 'repairDiffVolumeReliable', unit: 'boolean', read: (s) => boolToNumber(s.volumeReliable), lowerIsBetter: false },
  { metric: 'triangles', labelKey: 'repairDiffTriangles', unit: 'count', read: (s) => num(s.triangleCount), lowerIsBetter: null },
];

function statusFor(
  spec: RowSpec,
  before: number | null,
  after: number | null,
  regressions: Set<RepairDiffMetric>,
  improvements: Set<RepairDiffMetric>,
): { status: RepairDiffStatus; delta: number | null } {
  const delta = before === null || after === null ? null : Number((after - before).toFixed(4));
  if (regressions.has(spec.metric)) return { status: 'regression', delta };
  if (improvements.has(spec.metric)) return { status: 'improvement', delta };
  if (delta === null) return { status: 'unknown', delta };
  if (delta === 0) return { status: 'unchanged', delta };
  if (spec.lowerIsBetter === null) return { status: 'neutral', delta };
  const better = spec.lowerIsBetter ? delta < 0 : delta > 0;
  return { status: better ? 'improvement' : 'regression', delta };
}

/**
 * Build the diff table for `verification` under `identity`.
 *
 * `verification.before/after` are snapshots; the policy identity has to come
 * from the analyses they were taken from, which the caller holds.
 */
export function buildRepairDiff(
  verification: RepairVerification | null | undefined,
  identity: RepairPolicyIdentity = { before: null, after: null },
): RepairDiff {
  const comparability = comparePolicy(identity);
  const deltasVisible = comparability !== 'policy_mismatch';

  if (!verification) {
    return { comparability, deltasVisible, rows: [] };
  }

  const regressions = new Set<RepairDiffMetric>();
  for (const regression of verification.regressions) {
    const metric = CODE_METRIC[regression.code];
    if (metric) regressions.add(metric);
  }
  const improvements = new Set<RepairDiffMetric>();
  for (const improvement of verification.improvements) {
    const metric = CODE_METRIC[improvement.code];
    if (metric) improvements.add(metric);
  }

  const rows = ROW_SPECS.map((spec) => {
    const before = verification.before ? spec.read(verification.before) : null;
    const after = verification.after ? spec.read(verification.after) : null;
    const { status, delta } = statusFor(spec, before, after, regressions, improvements);
    return {
      metric: spec.metric,
      labelKey: spec.labelKey,
      unit: spec.unit,
      before,
      after,
      // Deltas are evidence only when the two runs are comparable.
      delta: deltasVisible ? delta : null,
      status: deltasVisible ? status : 'unknown',
    } satisfies RepairDiffRow;
  });

  return { comparability, deltasVisible, rows };
}

/** Codes split into the three groups the UI reports separately. */
export function summarizeRepairDiff(diff: RepairDiff): {
  regressions: RepairDiffMetric[];
  improvements: RepairDiffMetric[];
  unchanged: RepairDiffMetric[];
} {
  return {
    regressions: diff.rows.filter((r) => r.status === 'regression').map((r) => r.metric),
    improvements: diff.rows.filter((r) => r.status === 'improvement').map((r) => r.metric),
    unchanged: diff.rows.filter((r) => r.status === 'unchanged').map((r) => r.metric),
  };
}
