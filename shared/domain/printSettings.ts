/**
 * PrintSettings — the single source of truth for print parameters.
 *
 * Units (encoded in the field names, never implied):
 * - lengths: `*Mm` — millimetres
 * - infill:  `infillPercent` — 0–100 percent. This is the ONE unit
 *   convention; legacy code that speaks in 0–1 fractions converts through
 *   `infillFractionToPercent` / `infillPercentToFraction` — the only two
 *   conversion points in the codebase. Do not multiply by 100 anywhere else.
 *
 * Provenance: every value carries its own `source` so the UI can distinguish
 * MEASURED/user-provided input from DEFAULT assumptions:
 * - `'user'`         — typed/chosen by the user
 * - `'sliced-file'`  — parsed out of real slicer output (G-code / 3MF metadata)
 * - `'default'`      — shipped assumption; results derived from it stay
 *                      labeled HEURISTIC and must never be shown as MEASURED.
 *
 * Validation is three-state (`valid | invalid | unknown`): missing
 * information returns `unknown` and is never coerced into a pass or a fail.
 * Every non-valid verdict carries a machine-readable reason (rule id, field,
 * offending value, allowed range).
 */

/** Where a print setting value came from. */
export type PrintSettingSource = 'user' | 'sliced-file' | 'default';

/** A value plus its provenance. */
export interface SourcedValue<T> {
  value: T;
  source: PrintSettingSource;
}

/**
 * The four print parameters this schema owns.
 *
 * ASSUMPTION A (thin-wall rule): the effective thin-wall threshold is
 * `2 × lineWidthMm` — the “~2× ” factor comes from the in-repo rule
 * “thin walls below ~2x nozzle diameter print poorly”
 * (client/src/agents/expertRegistry.ts) and the same 2× rule implemented for
 * construction extrusion (client/src/analysis/concrete.ts). We substitute
 * line width for nozzle diameter because the extruded bead width is what the
 * geometry is compared against. No document in this repo states
 * line width = nozzle diameter.
 *
 * ASSUMPTION B (default line width): the default is 0.4 mm, matching the
 * effective line width hard-coded today in
 * client/src/analysis/thermal.ts (`extrusionWidthMm = 0.4`). At defaults the
 * rule yields 2 × 0.4 = 0.8 mm — byte-identical to today's
 * `wallThickness.thinWallMm`, so no existing output changes.
 */
export interface PrintSettings {
  /** Nozzle bore diameter (mm). */
  nozzleDiameterMm: SourcedValue<number>;
  /** Extruded line width (mm). Drives the effective thin-wall threshold (see ASSUMPTION A/B). */
  lineWidthMm: SourcedValue<number>;
  /** Layer height (mm). Default mirrors `DEFAULT_ANALYSIS_THRESHOLDS.printTime.defaultLayerHeightMm`. */
  layerHeightMm: SourcedValue<number>;
  /** Infill density, 0–100 percent (the one unit convention — see file header). */
  infillPercent: SourcedValue<number>;
}

/**
 * Defaults equal to TODAY's behavior, so no existing output changes:
 * - nozzle 0.4 mm  — current default (client/src/lib/models/printTime.ts)
 * - line width 0.4 mm — current effective line width (thermal.ts extrusionWidthMm)
 * - layer height 0.2 mm — current default (thresholds.ts printTime.defaultLayerHeightMm)
 * - infill 20 % — the 0–100 equivalent of the current 0.2 fraction default
 * Every source is `'default'`: these are assumptions, never measurements.
 */
export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  nozzleDiameterMm: { value: 0.4, source: 'default' },
  lineWidthMm: { value: 0.4, source: 'default' },
  layerHeightMm: { value: 0.2, source: 'default' },
  infillPercent: { value: 20, source: 'default' },
};

/**
 * Convert a legacy 0–1 infill fraction to the schema's 0–100 percent.
 * One of the two sanctioned conversion points (see file header).
 */
export function infillFractionToPercent(fraction: number): number {
  return fraction * 100;
}

/**
 * Convert the schema's 0–100 percent back to a legacy 0–1 fraction.
 * One of the two sanctioned conversion points (see file header).
 */
export function infillPercentToFraction(percent: number): number {
  return percent / 100;
}

/** Machine-readable rule ids. One id per validation rule. */
export type PrintSettingsRuleId =
  | 'print-settings/required'
  | 'print-settings/nozzle-positive'
  | 'print-settings/line-width-positive'
  | 'print-settings/layer-height-positive'
  | 'print-settings/infill-interval'
  | 'print-settings/line-width-vs-nozzle';

/**
 * Allowed range, machine-readable:
 * - `present`         — the field must simply exist (unknown otherwise)
 * - `positive`        — finite number strictly greater than 0
 * - `interval`        — inclusive [min, max]
 * - `factor-interval` — inclusive [minFactor, maxFactor] × another field's value
 */
export type PrintSettingsAllowedRange =
  | { kind: 'present' }
  | { kind: 'positive' }
  | { kind: 'interval'; min: number; max: number }
  | { kind: 'factor-interval'; base: keyof PrintSettings; minFactor: number; maxFactor: number };

/** Why a verdict is not `valid`: rule id, field, offending value, allowed range. */
export interface PrintSettingsValidationReason {
  ruleId: PrintSettingsRuleId;
  field: keyof PrintSettings | null;
  value: number | undefined;
  allowedRange: PrintSettingsAllowedRange;
}

/** Three-state verdict — `unknown` is never coerced into valid or invalid. */
export type PrintSettingsValidation =
  | { status: 'valid' }
  | { status: 'invalid'; reason: PrintSettingsValidationReason }
  | { status: 'unknown'; reason: PrintSettingsValidationReason };

/** Fields in the order presence and value rules are evaluated. */
const FIELD_RULES = [
  { field: 'nozzleDiameterMm', ruleId: 'print-settings/nozzle-positive', range: { kind: 'positive' } as const },
  { field: 'lineWidthMm', ruleId: 'print-settings/line-width-positive', range: { kind: 'positive' } as const },
  { field: 'layerHeightMm', ruleId: 'print-settings/layer-height-positive', range: { kind: 'positive' } as const },
  { field: 'infillPercent', ruleId: 'print-settings/infill-interval', range: { kind: 'interval', min: 0, max: 100 } as const },
] as const;

/**
 * ASSUMPTION C (sanity band): a line width is treated as “wildly different
 * from the nozzle” — hence invalid — when it falls outside
 * [0.5 × nozzle, 2.0 × nozzle]. Nothing in this repo documents that band;
 * it is deliberately generous so ordinary slicer defaults (1.0×–1.2×) pass
 * while typos and unit mix-ups (e.g. 2.0 mm line width on a 0.4 mm nozzle)
 * fail loudly instead of being coerced.
 */
const LINE_WIDTH_VS_NOZZLE: Extract<PrintSettingsAllowedRange, { kind: 'factor-interval' }> = {
  kind: 'factor-interval',
  base: 'nozzleDiameterMm',
  minFactor: 0.5,
  maxFactor: 2.0,
};

function isPresent(wrapper: unknown): wrapper is { value: unknown; source: unknown } {
  return (
    typeof wrapper === 'object' &&
    wrapper !== null &&
    (wrapper as Record<string, unknown>).value !== undefined &&
    (wrapper as Record<string, unknown>).source !== undefined
  );
}

function unknownFor(field: keyof PrintSettings | null): PrintSettingsValidation {
  return {
    status: 'unknown',
    reason: { ruleId: 'print-settings/required', field, value: undefined, allowedRange: { kind: 'present' } },
  };
}

function invalidFor(
  ruleId: PrintSettingsRuleId,
  field: keyof PrintSettings,
  value: number | undefined,
  allowedRange: PrintSettingsAllowedRange,
): PrintSettingsValidation {
  return { status: 'invalid', reason: { ruleId, field, value, allowedRange } };
}

/**
 * Validate print settings. Three states, one verdict, machine-readable reason:
 * - `valid`   — every rule passed
 * - `invalid` — a present value violates a rule (nonsense is rejected, never coerced)
 * - `unknown` — a field (or the whole object) is missing; no information, so
 *               no pass/fail claim is made
 */
export function validatePrintSettings(input: unknown): PrintSettingsValidation {
  if (typeof input !== 'object' || input === null) {
    return unknownFor(null);
  }
  const record = input as Record<string, unknown>;

  // Presence first: a missing field means "unknown", not "invalid".
  for (const { field } of FIELD_RULES) {
    if (!isPresent(record[field])) {
      return unknownFor(field);
    }
  }

  // Per-field value rules, in FIELD_RULES order.
  for (const { field, ruleId, range } of FIELD_RULES) {
    const raw = (record[field] as { value: unknown }).value;
    const value = typeof raw === 'number' ? raw : undefined;
    if (value === undefined || !Number.isFinite(value)) {
      return invalidFor(ruleId, field, value, range);
    }
    if (range.kind === 'positive' && !(value > 0)) {
      return invalidFor(ruleId, field, value, range);
    }
    if (range.kind === 'interval' && (value < range.min || value > range.max)) {
      return invalidFor(ruleId, field, value, range);
    }
  }

  // Cross-field rule: line width vs nozzle (see ASSUMPTION C).
  const nozzle = (record.nozzleDiameterMm as { value: number }).value;
  const lineWidth = (record.lineWidthMm as { value: number }).value;
  if (
    !(lineWidth >= LINE_WIDTH_VS_NOZZLE.minFactor * nozzle) ||
    !(lineWidth <= LINE_WIDTH_VS_NOZZLE.maxFactor * nozzle)
  ) {
    return invalidFor('print-settings/line-width-vs-nozzle', 'lineWidthMm', lineWidth, LINE_WIDTH_VS_NOZZLE);
  }

  return { status: 'valid' };
}
