/**
 * Bridge between user-facing {@link PrintSettings} and the analysis threshold
 * table.
 *
 * Why this exists: `thresholds.wallThickness.thinWallMm` is shipped as a fixed
 * 0.8 mm, which silently encodes "2 × 0.4 mm line width". That assumption is
 * correct for a 0.4 mm nozzle and wrong everywhere else — a large-format FGF
 * bead of 0.6–1.2 mm makes 0.8 mm report thin walls that print fine, while a
 * 0.25 mm detail nozzle makes it miss walls that will fail.
 *
 * Contract (unchanged output by default), in one place:
 * - `settings` omitted or `null` → thresholds are returned untouched, so
 *   `getThresholds()` overrides and every existing golden/snapshot test keep
 *   their exact behaviour.
 * - `settings` present → the effective threshold becomes
 *   `2 × lineWidthMm` (ASSUMPTION A in shared/domain/printSettings.ts).
 *
 * Applying it here — once, before the analysis modules run — means every
 * consumer of `thresholds.wallThickness.thinWallMm` (validation, metrics,
 * report copy) inherits the same number instead of each having to remember.
 */
import type { AnalysisThresholds } from './thresholds';
import type { PrintSettings } from '@shared/domain/printSettings';

/**
 * Thin walls print poorly below ~2× the extruded bead width. Line width
 * substitutes for nozzle diameter because the bead — not the bore — is what the
 * geometry is compared against. Empirical rule, hence always HEURISTIC.
 */
export const THIN_WALL_LINE_WIDTH_FACTOR = 2;

/**
 * Effective thin-wall threshold (mm) for the given print settings.
 *
 * Returns the shipped threshold when `settings` is absent so that "not
 * provided" and "provided with defaults" stay distinguishable at the call site.
 */
export function effectiveThinWallMm(
  settings: PrintSettings | null | undefined,
  thresholds: AnalysisThresholds,
): number {
  if (!settings) return thresholds.wallThickness.thinWallMm;
  return THIN_WALL_LINE_WIDTH_FACTOR * settings.lineWidthMm.value;
}

/**
 * Return a copy of `thresholds` whose thin-wall threshold reflects
 * `settings`. Identity-preserving when no settings are supplied, so callers can
 * cheaply test whether the defaults path was taken.
 */
export function applyPrintSettingsToThresholds(
  thresholds: AnalysisThresholds,
  settings?: PrintSettings | null,
): AnalysisThresholds {
  if (!settings) return thresholds;
  const effective = effectiveThinWallMm(settings, thresholds);
  // Guard against a garbage line width (0 / NaN) wiping out the shipped
  // threshold: validation runs upstream in the UI, but a persisted pref can
  // outlive the code that wrote it.
  if (!Number.isFinite(effective) || effective <= 0) return thresholds;
  if (effective === thresholds.wallThickness.thinWallMm) return thresholds;
  return {
    ...thresholds,
    wallThickness: { ...thresholds.wallThickness, thinWallMm: effective },
  };
}

/**
 * Short, human-readable provenance tag for the analysed results, e.g.
 * `line 0.6mm` / `line 0.4mm (default)`. Shown next to thin-wall verdicts so a
 * user can tell which assumption produced the number.
 */
export function printSettingsLabel(settings?: PrintSettings | null): string | null {
  if (!settings) return null;
  const lw = settings.lineWidthMm;
  const rounded = Number(lw.value.toFixed(3)).toString();
  return lw.source === 'default'
    ? `line ${rounded}mm (default)`
    : `line ${rounded}mm (${lw.source})`;
}

/**
 * Stable fingerprint of the parameters a result was derived from.
 *
 * Purpose: results computed under different assumptions must not be compared or
 * merged silently (a 0.8 mm verdict and a 1.2 mm verdict are answers to
 * different questions). Deterministic and dependency-free so it can be stored
 * in analysis records and compared across sessions.
 */
export function printSettingsFingerprint(settings?: PrintSettings | null): string {
  if (!settings) return 'default';
  const round = (n: number) => Number(n.toFixed(3));
  return [
    `n${round(settings.nozzleDiameterMm.value)}`,
    `lw${round(settings.lineWidthMm.value)}`,
    `lh${round(settings.layerHeightMm.value)}`,
    `inf${round(settings.infillPercent.value)}`,
  ].join('/');
}
