import { useEffect, useMemo, useState } from 'react';
import { getTranslation, type Language, type TranslationKey } from '@/lib/i18n';
import {
  EMPTY_PRINT_SETTINGS_DRAFT,
  PRINT_SETTING_FIELDS,
  composePrintSettings,
  readSlicedFileOrigin,
  resolveFieldValue,
  type PrintSettingField,
  type PrintSettingsDraft,
  type SlicedFileMergeResult,
  type SlicedFileOrigin,
} from '@/lib/printSettingsPrefs';
import { SlicedFileImportControl } from '@/components/SlicedFileImportControl';
import { validatePrintSettings } from '@shared/domain/printSettings';

/**
 * The user's real print parameters — the answer to "what is this model actually
 * being printed with?".
 *
 * Why this exists: every thin-wall verdict in the app is a comparison against
 * `thinWallMm`, which ships as a flat 0.8 mm. That number silently assumes a
 * 0.4 mm line width, so on a large-format FGF machine printing 0.8 mm lines a
 * perfectly printable 1.2 mm wall reads as a thin-wall failure, and a 0.25 mm
 * resin-style line makes genuine 0.6 mm walls pass. Neither case is a bug in the
 * thickness measurement — the yardstick was wrong. These four inputs are the
 * user overriding the yardstick.
 *
 * Deliberately quiet: an empty panel is the normal state and changes nothing.
 * The threshold only moves once a line width is stated, and the panel always
 * shows the number actually in force so the reason for a verdict is visible
 * rather than buried.
 */
interface PrintSettingsPanelProps {
  draft: PrintSettingsDraft;
  onChange: (field: PrintSettingField, value: number | null) => void;
  /** Re-run analysis. Fired on blur/Enter, not per keystroke. */
  onCommit: () => void;
  onReset: () => void;
  /** Threshold currently applied (already resolved against the user's input). */
  effectiveThinWallMm: number;
  /** The shipped value, shown when nothing has been entered. */
  standardThinWallMm: number;
  busy?: boolean;
  language: Language;
  /**
   * Which fields were filled from a sliced file, if the caller already knows.
   * Omit to let the panel read the persisted provenance itself — the upload path
   * runs outside this component, so the panel cannot be told synchronously.
   */
  slicedFileOrigin?: SlicedFileOrigin | null;
}

const FIELDS: Array<{
  field: PrintSettingField;
  labelKey: TranslationKey;
  /** Suffix rendered after the input; the value itself is unitless. */
  suffix: string;
  step: string;
}> = [
  { field: 'nozzleDiameterMm', labelKey: 'printSettingsNozzle', suffix: 'mm', step: '0.1' },
  { field: 'lineWidthMm', labelKey: 'printSettingsLineWidth', suffix: 'mm', step: '0.05' },
  { field: 'layerHeightMm', labelKey: 'printSettingsLayerHeight', suffix: 'mm', step: '0.02' },
];

function toText(draft: PrintSettingsDraft): Record<PrintSettingField, string> {
  const out = {} as Record<PrintSettingField, string>;
  for (const field of PRINT_SETTING_FIELDS) {
    const value = draft[field];
    out[field] = value === null ? '' : String(value);
  }
  return out;
}

/**
 * Parse one input box.
 *
 * '' and whitespace mean "no opinion" (null) — NOT zero. A 0 mm line width
 * would collapse the thin-wall threshold and report every wall as fine, so an
 * empty box must never be interpreted as a number.
 */
function parseInput(raw: string): { kind: 'empty' } | { kind: 'value'; value: number } | { kind: 'garbage' } {
  const trimmed = raw.trim();
  if (trimmed === '') return { kind: 'empty' };
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return { kind: 'garbage' };
  return { kind: 'value', value };
}

export function PrintSettingsPanel({
  draft,
  onChange,
  onCommit,
  onReset,
  effectiveThinWallMm,
  standardThinWallMm,
  busy = false,
  language,
  slicedFileOrigin,
}: PrintSettingsPanelProps) {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    getTranslation(language, key, params);

  // Text is kept separately from the numeric draft so a half-typed "0." or "1,"
  // survives a re-render instead of snapping back to a parsed value.
  const [texts, setTexts] = useState(() => toText(draft));

  // Bumped on every successful import. The label must refresh even when the
  // caller's draft happened to already hold the imported numbers — then no
  // `onChange` fires, so a draft-only dependency would leave the new file name
  // invisible.
  const [importEpoch, setImportEpoch] = useState(0);

  // Re-derived whenever the draft changes: editing a field must retire its
  // "from benchy.gcode" label in the same tick, or the panel would claim the
  // file still explains a number the user just typed over.
  const origin = useMemo(
    () => (slicedFileOrigin !== undefined ? slicedFileOrigin : readSlicedFileOrigin()),
    [slicedFileOrigin, draft, importEpoch],
  );

  // Import hand-off runs in two passes on purpose. An import fills the boxes
  // through `onChange`, but the caller's analysis commit reads its own ref,
  // which only catches up in the render *after* the new draft lands. Committing
  // straight from the file handler would therefore re-run the pipeline under
  // the pre-import numbers and quietly report verdicts for a line width the user
  // just replaced. Phase 1 waits for that render; phase 2 commits.
  const [commitPhase, setCommitPhase] = useState<0 | 1 | 2>(0);

  useEffect(() => {
    if (commitPhase === 1) {
      setCommitPhase(2);
      return;
    }
    if (commitPhase === 2) {
      setCommitPhase(0);
      onCommit();
    }
  }, [commitPhase, onCommit]);

  const handleImported = (result: SlicedFileMergeResult) => {
    // Show the imported numbers as text, not just as placeholders: the user
    // asked for these values, so they belong in the boxes as if typed.
    setTexts(toText(result.draft));
    for (const field of PRINT_SETTING_FIELDS) {
      const value = result.draft[field];
      if (draft[field] !== value) onChange(field, value);
    }
    setImportEpoch(epoch => epoch + 1);
    setCommitPhase(1);
  };

  const handleInput = (field: PrintSettingField, raw: string) => {
    setTexts(prev => ({ ...prev, [field]: raw }));
    const parsed = parseInput(raw);
    if (parsed.kind === 'empty') onChange(field, null);
    else if (parsed.kind === 'value') onChange(field, parsed.value);
    // 'garbage' keeps the typed text on screen but leaves the applied settings
    // alone — an unparseable box is not a request to change the threshold.
  };

  const handleReset = () => {
    setTexts(toText(EMPTY_PRINT_SETTINGS_DRAFT));
    onReset();
  };

  const composed = composePrintSettings(draft);
  const validation = composed ? validatePrintSettings(composed) : null;
  const rangeError = validation && validation.status === 'invalid' ? validation : null;
  const usesDefaults = composed === null;

  const range = rangeError
    ? (rangeError.reason.allowedRange as { minFactor?: number; maxFactor?: number })
    : null;

  return (
    <div className="mt-2 border border-border/40 rounded-sm px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2 mb-1.5">
        <div className="text-[11px] font-mono tracking-widest text-muted-foreground/60 uppercase">
          {t('printSettingsHeading')}
        </div>
        <button
          type="button"
          onClick={handleReset}
          disabled={usesDefaults}
          className="text-[11px] font-mono text-muted-foreground/60 hover:text-foreground transition-colors disabled:opacity-30 disabled:hover:text-muted-foreground/60"
        >
          {t('printSettingsReset')}
        </button>
      </div>

      <p className="text-[11px] text-muted-foreground/60 leading-relaxed mb-2">
        {t('printSettingsCaption', { mm: standardThinWallMm })}
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {FIELDS.map(({ field, labelKey, suffix, step }) => {
          const placeholder = resolveFieldValue(draft, field);
          const followsNozzle = field === 'lineWidthMm' && draft.lineWidthMm === null && draft.nozzleDiameterMm !== null;
          const fromFile = origin?.fields.includes(field) ?? false;
          return (
            <label key={field} className="flex flex-col gap-0.5">
              <span className="text-[10px] font-mono text-muted-foreground/50 truncate">
                {t(labelKey)}
              </span>
              <span className="flex items-baseline gap-1">
                <input
                  type="number"
                  inputMode="decimal"
                  step={step}
                  min="0"
                  value={texts[field]}
                  placeholder={placeholder === null ? '' : String(placeholder)}
                  onChange={(e) => handleInput(field, e.target.value)}
                  onBlur={onCommit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onCommit();
                    }
                  }}
                  className="w-full bg-transparent border border-border/60 rounded-sm px-1.5 py-0.5 text-[12px] font-mono tabular-nums focus:outline-none focus:border-foreground/40"
                />
                <span className="text-[10px] font-mono text-muted-foreground/40 shrink-0">{suffix}</span>
              </span>
              {followsNozzle && (
                <span className="text-[9px] font-mono text-muted-foreground/40 truncate">
                  {t('printSettingsFollowsNozzle')}
                </span>
              )}
              {fromFile && origin && (
                <span
                  className="text-[9px] font-mono text-muted-foreground/40 truncate"
                  title={t('printSettingsFromFileHint')}
                >
                  {t('printSettingsFromFile', { file: origin.fileName })}
                </span>
              )}
            </label>
          );
        })}
      </div>

      {/* Secondary path, kept below the boxes so it never competes with typing
          for attention. */}
      <div className="mt-2">
        <SlicedFileImportControl language={language} onImported={handleImported} disabled={busy} />
      </div>

      <div className="mt-2 pt-2 border-t border-border/30 text-[11px] font-mono flex flex-wrap items-baseline gap-x-2">
        <span className="text-muted-foreground/70 tabular-nums">
          {t('printSettingsEffective', { mm: Number(effectiveThinWallMm.toFixed(3)) })}
        </span>
        {usesDefaults && (
          <span className="text-muted-foreground/40">
            {t('printSettingsDefaultNote', { mm: standardThinWallMm })}
          </span>
        )}
        {rangeError && (
          <span className="text-destructive/80">
            {t('printSettingsErrorRange', {
              min: range?.minFactor ?? 0.5,
              max: range?.maxFactor ?? 2,
            })}
          </span>
        )}
        {busy && <span className="text-muted-foreground/50">{t('printSettingsReanalyzing')}</span>}
      </div>
    </div>
  );
}
