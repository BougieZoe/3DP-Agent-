/**
 * Persistence + composition for {@link PrintSettings}.
 *
 * The UI keeps four *optional* numbers: an empty field means "I have not told
 * you, use your assumption". That is deliberately not the same as `0`, and not
 * the same as `DEFAULT_PRINT_SETTINGS` — the difference decides whether the
 * analysis runs on the shipped 0.8 mm threshold or on a user-specific one.
 *
 *   all fields empty  → return `null`  → thresholds untouched (today's output)
 *   any field filled  → return settings with per-field provenance
 *
 * Provenance matters downstream: a threshold derived from a typed-in line width
 * is still HEURISTIC (the 2× rule is empirical), but the UI can now say *which*
 * assumption produced the verdict, and results computed under different line
 * widths are never compared as if they answered the same question.
 */
import {
  DEFAULT_PRINT_SETTINGS,
  type PrintSettings,
} from '@shared/domain/printSettings';
import { readNumberPref, writeNumberPref } from './prefs';

/** The parameter fields exposed as inputs, in display order. */
export const PRINT_SETTING_FIELDS = [
  'nozzleDiameterMm',
  'lineWidthMm',
  'layerHeightMm',
  'infillPercent',
] as const;

export type PrintSettingField = (typeof PRINT_SETTING_FIELDS)[number];

/** Raw UI state: `null` = field left empty by the user. */
export type PrintSettingsDraft = Record<PrintSettingField, number | null>;

const PREF_KEYS: Record<PrintSettingField, string> = {
  nozzleDiameterMm: 'print.nozzleDiameterMm',
  lineWidthMm: 'print.lineWidthMm',
  layerHeightMm: 'print.layerHeightMm',
  infillPercent: 'print.infillPercent',
};

export const EMPTY_PRINT_SETTINGS_DRAFT: PrintSettingsDraft = {
  nozzleDiameterMm: null,
  lineWidthMm: null,
  layerHeightMm: null,
  infillPercent: null,
};

/** Read the persisted draft. Never throws; blank fields stay `null`. */
export function readPrintSettingsDraft(): PrintSettingsDraft {
  return {
    nozzleDiameterMm: readNumberPref(PREF_KEYS.nozzleDiameterMm),
    lineWidthMm: readNumberPref(PREF_KEYS.lineWidthMm),
    layerHeightMm: readNumberPref(PREF_KEYS.layerHeightMm),
    infillPercent: readNumberPref(PREF_KEYS.infillPercent),
  };
}

/** Persist the draft; empty fields clear their key rather than storing `0`. */
export function writePrintSettingsDraft(draft: PrintSettingsDraft): void {
  for (const field of PRINT_SETTING_FIELDS) {
    writeNumberPref(PREF_KEYS[field], draft[field]);
  }
}

/** True when the user has stated at least one parameter. */
export function isDraftEmpty(draft: PrintSettingsDraft): boolean {
  return PRINT_SETTING_FIELDS.every(field => draft[field] === null);
}

/**
 * Fold the draft into a {@link PrintSettings}, or `null` when nothing is set.
 *
 * Line width follows the nozzle when the user states only a nozzle: the
 * extruded bead tracks the bore, and keeping the 0.4 mm default while the nozzle
 * reads 1.2 mm would preserve the exact false positive this feature exists to
 * remove (a 1.2 mm bead prints walls that 0.8 mm calls too thin). The UI shows
 * the follow value in the line-width placeholder, so the substitution is
 * visible rather than silent.
 */
export function composePrintSettings(
  draft: PrintSettingsDraft,
): PrintSettings | null {
  if (isDraftEmpty(draft)) return null;

  const nozzle = draft.nozzleDiameterMm;
  const lineWidth = draft.lineWidthMm ?? nozzle;
  const layerHeight = draft.layerHeightMm;
  const infill = draft.infillPercent;

  return {
    nozzleDiameterMm:
      nozzle !== null ? { value: nozzle, source: 'user' } : DEFAULT_PRINT_SETTINGS.nozzleDiameterMm,
    lineWidthMm:
      lineWidth !== null ? { value: lineWidth, source: 'user' } : DEFAULT_PRINT_SETTINGS.lineWidthMm,
    layerHeightMm:
      layerHeight !== null ? { value: layerHeight, source: 'user' } : DEFAULT_PRINT_SETTINGS.layerHeightMm,
    infillPercent:
      infill !== null ? { value: infill, source: 'user' } : DEFAULT_PRINT_SETTINGS.infillPercent,
  };
}

/**
 * Value a field will actually contribute, for placeholders: the typed value, or
 * the value it falls back to (nozzle-following included), or the shipped
 * default.
 */
export function resolveFieldValue(
  draft: PrintSettingsDraft,
  field: PrintSettingField,
): number {
  if (draft[field] !== null) return draft[field] as number;
  if (field === 'lineWidthMm' && draft.nozzleDiameterMm !== null) {
    return draft.nozzleDiameterMm;
  }
  return DEFAULT_PRINT_SETTINGS[field].value;
}
