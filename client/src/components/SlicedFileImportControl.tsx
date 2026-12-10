import { useRef, useState } from 'react';
import { getTranslation, type Language, type TranslationKey } from '@/lib/i18n';
import { canReadThreeMF, parsePrintSettingsFromFile } from '@/analysis/slicedFileParams';
import { applySlicedFileSettings, type SlicedFileMergeResult } from '@/lib/printSettingsPrefs';

/**
 * "Import from a sliced file" — the secondary way into the print-parameter
 * panel.
 *
 * Why it exists: the panel's four boxes ask the user to read numbers off their
 * slicer's screen and retype them. Those numbers are already in the file they
 * sliced — in the G-code header, in the Cura tail block, or in the `.3mf`
 * project config — so retyping is both tedious and a source of transcription
 * errors that silently move a thin-wall threshold.
 *
 * Deliberately a link, not a primary button: typing is still the main path and
 * an empty panel is still the normal state (see {@link PrintSettingsPanel}).
 * This control only *offers* the shortcut, and it never overwrites a number the
 * user typed — {@link applySlicedFileSettings} owns that rule, so the failure
 * mode here is "nothing happened", explained in words, rather than a silent
 * no-op or a surprise overwrite.
 *
 * Read failures are all surfaced explicitly. A parser returning `null` covers
 * three very different situations — an unknown format, a `.3mf` in a browser
 * (no system `unzip`), and a file with no settings block — and saying "could not
 * read" to a user whose real problem is "you are on the web build" is a dead
 * end. Each case gets its own sentence.
 */
export const SLICED_FILE_ACCEPT = '.gcode,.3mf';

type ImportOutcome =
  | { kind: 'applied'; file: string; filled: number; kept: number }
  | { kind: 'kept-manual'; file: string; kept: number }
  | { kind: 'empty'; file: string }
  | { kind: 'failed'; file: string }
  | { kind: 'needs-desktop'; file: string };

interface SlicedFileImportControlProps {
  language: Language;
  /**
   * Fired after a merge that actually filled something, with the merged result
   * so the panel can show the new numbers and the new provenance immediately.
   */
  onImported: (result: SlicedFileMergeResult) => void;
  disabled?: boolean;
}

/** FileReader fallback for runtimes whose `File` predates `arrayBuffer()`. */
function readArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('FileReader returned a non-binary result'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsArrayBuffer(file);
  });
}

function isThreeMF(name: string): boolean {
  return name.toLowerCase().endsWith('.3mf');
}

/** Did the parsed file carry any of the parameters the panel can show? */
function hasReadableValues(parsed: {
  nozzleDiameterMm?: number;
  lineWidthMm?: number;
  layerHeightMM?: number;
}): boolean {
  return (
    parsed.nozzleDiameterMm !== undefined ||
    parsed.lineWidthMm !== undefined ||
    parsed.layerHeightMM !== undefined
  );
}

export function SlicedFileImportControl({
  language,
  onImported,
  disabled = false,
}: SlicedFileImportControlProps) {
  const t = (key: TranslationKey, params?: Record<string, string | number>) =>
    getTranslation(language, key, params);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [reading, setReading] = useState(false);

  const handleFile = async (file: File) => {
    setReading(true);
    setOutcome(null);
    try {
      const buffer = await readArrayBuffer(file);
      const parsed = parsePrintSettingsFromFile(buffer, file.name);

      if (!parsed) {
        // `.3mf` on the web build is not a corrupt file — the runtime simply
        // cannot unzip it. Say so, otherwise the user retries the same file.
        setOutcome(
          isThreeMF(file.name) && !canReadThreeMF()
            ? { kind: 'needs-desktop', file: file.name }
            : { kind: 'failed', file: file.name },
        );
        return;
      }

      if (!hasReadableValues(parsed)) {
        setOutcome({ kind: 'empty', file: file.name });
        return;
      }

      const result = applySlicedFileSettings(parsed, file.name);

      // Nothing landed: either the file said nothing new, or every field it
      // touched was typed by hand. Both are "no change", but they are not the
      // same message — the second one must not read like a failure.
      if (result.filled.length === 0 && result.keptManual.length === 0) {
        setOutcome({ kind: 'empty', file: file.name });
        return;
      }
      if (result.filled.length === 0) {
        setOutcome({ kind: 'kept-manual', file: file.name, kept: result.keptManual.length });
        return;
      }

      onImported(result);
      setOutcome({
        kind: 'applied',
        file: file.name,
        filled: result.filled.length,
        kept: result.keptManual.length,
      });
    } catch {
      // Unreadable file object (permissions, revoked handle, OOM) — same user
      // story as an unparseable file, and equally not worth a stack trace.
      setOutcome({ kind: 'failed', file: file.name });
    } finally {
      setReading(false);
      // Clear the input so re-picking the same file after a re-slice fires
      // `change` again instead of being swallowed as "no change".
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const status: { text: string; tone: 'ok' | 'muted' | 'warn' } | null = outcome
    ? outcome.kind === 'applied'
      ? {
          text: t('printSettingsImportApplied', { file: outcome.file, count: outcome.filled }),
          tone: 'ok',
        }
      : outcome.kind === 'kept-manual'
        ? { text: t('printSettingsImportAllManual', { file: outcome.file }), tone: 'muted' }
        : outcome.kind === 'empty'
          ? { text: t('printSettingsImportEmpty', { file: outcome.file }), tone: 'warn' }
          : outcome.kind === 'needs-desktop'
            ? { text: t('printSettingsImportNeedsDesktop', { file: outcome.file }), tone: 'warn' }
            : { text: t('printSettingsImportFailed', { file: outcome.file }), tone: 'warn' }
    : null;

  // A successful import that also left typed values alone deserves both lines:
  // "3 filled" alone would hide that one of the four boxes was deliberately
  // left untouched.
  const keptNote =
    outcome?.kind === 'applied' && outcome.kept > 0
      ? t('printSettingsImportKept', { count: outcome.kept })
      : null;

  const statusTone =
    status?.tone === 'warn'
      ? 'text-destructive/80'
      : status?.tone === 'ok'
        ? 'text-muted-foreground/70'
        : 'text-muted-foreground/50';

  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
      <input
        ref={inputRef}
        type="file"
        accept={SLICED_FILE_ACCEPT}
        className="hidden"
        data-testid="sliced-file-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFile(file);
        }}
      />
      <button
        type="button"
        disabled={disabled || reading}
        onClick={() => inputRef.current?.click()}
        title={t('printSettingsImportHint')}
        className="text-[11px] font-mono text-muted-foreground/50 hover:text-foreground transition-colors underline decoration-dotted underline-offset-2 disabled:opacity-30 disabled:hover:text-muted-foreground/50"
      >
        {reading ? t('printSettingsImportReading') : t('printSettingsImportAction')}
      </button>
      {status && (
        <span className={`text-[11px] font-mono ${statusTone} break-words min-w-0`}>{status.text}</span>
      )}
      {keptNote && (
        <span className="text-[11px] font-mono text-muted-foreground/40 break-words min-w-0">
          {keptNote}
        </span>
      )}
    </div>
  );
}
