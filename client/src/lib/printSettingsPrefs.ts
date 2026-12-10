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
 *
 * Since Step 3 a value can also arrive from a real slicing artefact
 * (.3mf/.gcode). That is why each field carries an {@link PrintSettingOrigin}:
 * a number read out of `benchy.gcode` is still the user's machine talking, but
 * it is not something they typed, so the UI has to label it and a re-import has
 * to be allowed to refresh it — while a number the user typed is never
 * overwritten by a file.
 */
import {
  DEFAULT_PRINT_SETTINGS,
  type PrintSettingSource,
  type PrintSettings,
  type SourcedValue,
} from '@shared/domain/printSettings';
import { buildSourcedValue, type SlicedFilePrintSettings } from '@/analysis/slicedFileParams';
import {
  readNumberPref,
  readPref,
  readTextPref,
  removePref,
  writeNumberPref,
  writePref,
} from './prefs';

/** The parameter fields exposed as inputs, in display order. */
export const PRINT_SETTING_FIELDS = [
  'nozzleDiameterMm',
  'lineWidthMm',
  'layerHeightMm',
  'infillPercent',
] as const;

export type PrintSettingField = (typeof PRINT_SETTING_FIELDS)[number];

/**
 * The subset of fields a sliced file is allowed to supply.
 *
 * `infillPercent` deliberately stays in {@link PRINT_SETTING_FIELDS} — it belongs
 * to the domain model and to already-persisted prefs — but Step 2 took its input
 * box off the panel and nothing downstream consumes it. An import that filled it
 * would write a number the user can neither see nor clear, that changes no
 * verdict, and that still inflated "filled 4 field(s)" into a count of things
 * that do not exist on screen. So the import path walks this subset instead.
 */
export const SLICED_FILE_IMPORT_FIELDS = [
  'nozzleDiameterMm',
  'lineWidthMm',
  'layerHeightMm',
] as const;

export type SlicedFileImportField = (typeof SLICED_FILE_IMPORT_FIELDS)[number];

/** Raw UI state: `null` = field left empty by the user. */
export type PrintSettingsDraft = Record<PrintSettingField, number | null>;

const PREF_KEYS: Record<PrintSettingField, string> = {
  nozzleDiameterMm: 'print.nozzleDiameterMm',
  lineWidthMm: 'print.lineWidthMm',
  layerHeightMm: 'print.layerHeightMm',
  infillPercent: 'print.infillPercent',
};

// ─── Provenance ────────────────────────────────────────────────────────────────

/**
 * Where a draft number came from, as the UI and the merge layer understand it.
 *
 * `manual` covers both "typed by the user" and "nothing stated yet"; the
 * distinction only matters for values that actually exist, and a `null` field is
 * never attributed to a file anyway.
 */
export type PrintSettingOrigin = 'manual' | 'sliced-file';

const PRINT_SETTING_ORIGINS: readonly PrintSettingOrigin[] = ['manual', 'sliced-file'];

export type PrintSettingsOrigins = Record<PrintSettingField, PrintSettingOrigin>;

/** Nothing came from a file: the shipped default for every field. */
export const MANUAL_PRINT_SETTINGS_ORIGINS: PrintSettingsOrigins = {
  nozzleDiameterMm: 'manual',
  lineWidthMm: 'manual',
  layerHeightMm: 'manual',
  infillPercent: 'manual',
};

const ORIGIN_PREF_KEYS: Record<PrintSettingField, string> = {
  nozzleDiameterMm: 'print.origin.nozzleDiameterMm',
  lineWidthMm: 'print.origin.lineWidthMm',
  layerHeightMm: 'print.origin.layerHeightMm',
  infillPercent: 'print.origin.infillPercent',
};

/** Snapshot of the number the file supplied, per field. */
const IMPORTED_PREF_KEYS: Record<PrintSettingField, string> = {
  nozzleDiameterMm: 'print.sliced.nozzleDiameterMm',
  lineWidthMm: 'print.sliced.lineWidthMm',
  layerHeightMm: 'print.sliced.layerHeightMm',
  infillPercent: 'print.sliced.infillPercent',
};

const SLICED_FILE_NAME_KEY = 'print.sliced.fileName';
const SLICED_FILE_SOURCE_KEY = 'print.sliced.source';

function readDeclaredOrigins(): PrintSettingsOrigins {
  return {
    nozzleDiameterMm: readPref(ORIGIN_PREF_KEYS.nozzleDiameterMm, PRINT_SETTING_ORIGINS, 'manual'),
    lineWidthMm: readPref(ORIGIN_PREF_KEYS.lineWidthMm, PRINT_SETTING_ORIGINS, 'manual'),
    layerHeightMm: readPref(ORIGIN_PREF_KEYS.layerHeightMm, PRINT_SETTING_ORIGINS, 'manual'),
    infillPercent: readPref(ORIGIN_PREF_KEYS.infillPercent, PRINT_SETTING_ORIGINS, 'manual'),
  };
}

function readImportedValues(): Partial<Record<PrintSettingField, number>> {
  const out: Partial<Record<PrintSettingField, number>> = {};
  for (const field of PRINT_SETTING_FIELDS) {
    const value = readNumberPref(IMPORTED_PREF_KEYS[field]);
    if (value !== null) out[field] = value;
  }
  return out;
}

/**
 * Reconcile the stored provenance against the stored numbers.
 *
 * Why this is not just `readPref`: the panel hands edits to `onChange`, whose
 * writer ({@link writePrintSettingsDraft}) may be called by UI code that knows
 * nothing about provenance. Rather than depend on every caller remembering to
 * downgrade the label, provenance is re-derived from the number itself — a
 * stored value that no longer equals what the file provided has been edited, so
 * it is `manual` again. Clearing a field also drops the file attribution, since
 * an empty box is "no opinion", not "the file said nothing".
 */
function deriveOrigins(
  draft: PrintSettingsDraft,
  declared: PrintSettingsOrigins,
  imported: Partial<Record<PrintSettingField, number>>,
): PrintSettingsOrigins {
  const out = {} as PrintSettingsOrigins;
  // Only importable fields can ever be `sliced-file`; everything else is
  // hand-owned by definition, so `infillPercent` is pinned to `manual` here
  // rather than re-derived. That also launders any `sliced-file` provenance left
  // in storage by an older build that still imported it.
  for (const field of SLICED_FILE_IMPORT_FIELDS) {
    const value = draft[field];
    const fromFile = imported[field];
    const stillTheFileValue =
      declared[field] === 'sliced-file' && value !== null && fromFile !== undefined && value === fromFile;
    out[field] = stillTheFileValue ? 'sliced-file' : 'manual';
  }
  out.infillPercent = 'manual';
  return out;
}

/** Provenance currently in force, already reconciled with the stored numbers. */
export function readPrintSettingsOrigins(): PrintSettingsOrigins {
  return deriveOrigins(readPrintSettingsDraft(), readDeclaredOrigins(), readImportedValues());
}

/** Persist provenance verbatim. Prefer {@link applySlicedFileSettings} over this. */
export function writePrintSettingsOrigins(origins: PrintSettingsOrigins): void {
  for (const field of PRINT_SETTING_FIELDS) {
    writePref(ORIGIN_PREF_KEYS[field], origins[field]);
  }
}

/** What a "from benchy.gcode" label needs to know. */
export interface SlicedFileOrigin {
  fileName: string;
  /** Slicer artefact the values came from, when recorded. */
  format: 'gcode' | '3mf' | null;
  /** Fields still carrying a value the file supplied, in display order. */
  fields: PrintSettingField[];
}

/**
 * Which fields, if any, currently show a value read out of a sliced file.
 * `null` when nothing qualifies — the normal state, and the one that must not
 * render a stray label.
 */
export function readSlicedFileOrigin(): SlicedFileOrigin | null {
  const origins = readPrintSettingsOrigins();
  const fields = PRINT_SETTING_FIELDS.filter(field => origins[field] === 'sliced-file');
  const fileName = readTextPref(SLICED_FILE_NAME_KEY);
  if (fields.length === 0 || !fileName) return null;
  const rawSource = readTextPref(SLICED_FILE_SOURCE_KEY);
  return {
    fileName,
    format: rawSource === 'gcode' || rawSource === '3mf' ? rawSource : null,
    fields,
  };
}

/** Drop every trace of a sliced-file import (used by reset / re-import). */
export function clearSlicedFileOrigin(): void {
  for (const field of PRINT_SETTING_FIELDS) {
    writePref(ORIGIN_PREF_KEYS[field], 'manual');
    removePref(IMPORTED_PREF_KEYS[field]);
  }
  removePref(SLICED_FILE_NAME_KEY);
  removePref(SLICED_FILE_SOURCE_KEY);
}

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

/**
 * Persist the draft; empty fields clear their key rather than storing `0`.
 *
 * Also keeps provenance honest: this is the only writer the panel's edit path
 * reaches, so it is the right place to notice that a number has changed by hand
 * and to downgrade its label accordingly (see {@link deriveOrigins}).
 */
export function writePrintSettingsDraft(draft: PrintSettingsDraft): void {
  for (const field of PRINT_SETTING_FIELDS) {
    writeNumberPref(PREF_KEYS[field], draft[field]);
  }

  const declared = readDeclaredOrigins();
  const derived = deriveOrigins(draft, declared, readImportedValues());
  for (const field of PRINT_SETTING_FIELDS) {
    if (derived[field] !== declared[field]) writePref(ORIGIN_PREF_KEYS[field], derived[field]);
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
 *
 * `origins` decides the `source` stamped on each value: a field fed by a sliced
 * file stays `sliced-file` (so the verdict can say where its threshold came
 * from) while everything else stays `user`. Omitting `origins` reproduces the
 * pre-Step-3 behaviour — everything the user stated is `user`.
 */
export function composePrintSettings(
  draft: PrintSettingsDraft,
  origins: PrintSettingsOrigins = MANUAL_PRINT_SETTINGS_ORIGINS,
): PrintSettings | null {
  if (isDraftEmpty(draft)) return null;

  const nozzle = draft.nozzleDiameterMm;
  const lineWidth = draft.lineWidthMm ?? nozzle;
  const layerHeight = draft.layerHeightMm;
  const infill = draft.infillPercent;

  const sliced = (value: number, fromFile: boolean): SourcedValue<number> =>
    fromFile ? buildSourcedValue(value) : { value, source: 'user' satisfies PrintSettingSource };

  return {
    nozzleDiameterMm:
      nozzle !== null
        ? sliced(nozzle, origins.nozzleDiameterMm === 'sliced-file')
        : DEFAULT_PRINT_SETTINGS.nozzleDiameterMm,
    // A followed line width inherits the nozzle's provenance: it was not typed
    // by hand either, so attributing it to the user would be a lie.
    lineWidthMm:
      lineWidth !== null
        ? sliced(
            lineWidth,
            draft.lineWidthMm !== null
              ? origins.lineWidthMm === 'sliced-file'
              : origins.nozzleDiameterMm === 'sliced-file',
          )
        : DEFAULT_PRINT_SETTINGS.lineWidthMm,
    layerHeightMm:
      layerHeight !== null
        ? sliced(layerHeight, origins.layerHeightMm === 'sliced-file')
        : DEFAULT_PRINT_SETTINGS.layerHeightMm,
    infillPercent:
      infill !== null
        ? sliced(infill, origins.infillPercent === 'sliced-file')
        : DEFAULT_PRINT_SETTINGS.infillPercent,
  };
}

// ─── Sliced-file merge (field-level backfill) ──────────────────────────────────

/** Outcome of folding a parsed file into the draft. */
export interface SlicedFileMergeResult {
  draft: PrintSettingsDraft;
  origins: PrintSettingsOrigins;
  /** Fields the file filled (or refreshed) because they carried no hand input. */
  filled: PrintSettingField[];
  /** Fields left alone because the user had typed them. */
  keptManual: PrintSettingField[];
  /** File name to label the values with, or `null` when nothing came from it. */
  fileName: string | null;
}

/**
 * What the parser found, narrowed to {@link SLICED_FILE_IMPORT_FIELDS}.
 *
 * The parser still reports `infillPercent` (a slicer writes it, and the domain
 * model keeps it), but dropping it here is what keeps it out of the draft, out
 * of `filled`, and out of the on-screen count.
 */
function slicedFileValues(
  parsed: SlicedFilePrintSettings,
): Partial<Record<SlicedFileImportField, number>> {
  const out: Partial<Record<SlicedFileImportField, number>> = {};
  if (parsed.nozzleDiameterMm !== undefined) out.nozzleDiameterMm = parsed.nozzleDiameterMm;
  if (parsed.lineWidthMm !== undefined) out.lineWidthMm = parsed.lineWidthMm;
  if (parsed.layerHeightMM !== undefined) out.layerHeightMm = parsed.layerHeightMM;
  return out;
}

/**
 * Field-level merge of a parsed file into the draft. Pure — no storage access.
 *
 * The rule is asymmetric on purpose. A file may only fill a blank field: typing
 * 0.6 mm and then loading an old G-code must not silently move the threshold back
 * to 0.4 mm, because that would change a verdict the user already read. A value
 * that itself came from a file is not hand input, so a fresh import is allowed
 * to refresh it — otherwise re-slicing with a new nozzle could never be picked
 * up without clearing the form by hand.
 *
 * A field the user has since edited is `manual` again (see
 * {@link deriveOrigins}) and is therefore protected exactly like typed input.
 */
export function mergeSlicedFileSettings(
  draft: PrintSettingsDraft,
  origins: PrintSettingsOrigins,
  parsed: SlicedFilePrintSettings | null,
  fileName: string | null,
): SlicedFileMergeResult {
  const nextDraft: PrintSettingsDraft = { ...draft };
  const nextOrigins: PrintSettingsOrigins = { ...origins };
  const filled: PrintSettingField[] = [];
  const keptManual: PrintSettingField[] = [];

  const values = parsed ? slicedFileValues(parsed) : {};
  // Only the fields the panel actually shows: the merge must not invent values
  // the user cannot see, review, or clear.
  for (const field of SLICED_FILE_IMPORT_FIELDS) {
    const value = values[field];
    if (value === undefined) continue;

    const touchedByHand = draft[field] !== null && origins[field] !== 'sliced-file';
    if (touchedByHand) {
      keptManual.push(field);
      continue;
    }

    nextDraft[field] = value;
    nextOrigins[field] = 'sliced-file';
    filled.push(field);
  }

  const anyFromFile = PRINT_SETTING_FIELDS.some(field => nextOrigins[field] === 'sliced-file');
  return {
    draft: nextDraft,
    origins: nextOrigins,
    filled,
    keptManual,
    fileName: anyFromFile && fileName ? fileName : null,
  };
}

/**
 * Storage-level wrapper around {@link mergeSlicedFileSettings}: reads the current
 * draft, merges, persists values *and* provenance, and reports what happened so
 * the caller can show "filled {fields} from {file}".
 *
 * This is the entry point the upload layer (Step 3C) is meant to call; keeping it
 * here means the UI never has to know which keys hold provenance.
 */
export function applySlicedFileSettings(
  parsed: SlicedFilePrintSettings | null,
  fileName: string,
): SlicedFileMergeResult {
  const draft = readPrintSettingsDraft();
  const origins = readPrintSettingsOrigins();
  const result = mergeSlicedFileSettings(draft, origins, parsed, fileName);

  // Numbers first, provenance second: writePrintSettingsDraft re-derives labels
  // from the numbers it just stored, so writing them in this order leaves the
  // two consistent instead of momentarily contradicting each other.
  writePrintSettingsDraft(result.draft);
  for (const field of SLICED_FILE_IMPORT_FIELDS) {
    const fromFile = result.origins[field] === 'sliced-file';
    writePref(ORIGIN_PREF_KEYS[field], result.origins[field]);
    writeNumberPref(IMPORTED_PREF_KEYS[field], fromFile ? result.draft[field] : null);
  }

  const anyFromFile = SLICED_FILE_IMPORT_FIELDS.some(
    field => result.origins[field] === 'sliced-file',
  );
  if (anyFromFile) {
    // Keep the earlier name when this import contributed nothing new: the fields
    // still on screen were read from that file, and the label must say so.
    const name = result.fileName ?? readTextPref(SLICED_FILE_NAME_KEY);
    if (name) writePref(SLICED_FILE_NAME_KEY, name);
    else removePref(SLICED_FILE_NAME_KEY);
    if (parsed) writePref(SLICED_FILE_SOURCE_KEY, parsed.source);
    return { ...result, fileName: name ?? null };
  }

  removePref(SLICED_FILE_NAME_KEY);
  removePref(SLICED_FILE_SOURCE_KEY);
  return { ...result, fileName: null };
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
