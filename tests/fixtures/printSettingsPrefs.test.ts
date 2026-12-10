/**
 * Draft (what the user typed) → PrintSettings (what the analysis consumes).
 *
 * The distinction that matters: an empty field is *not* zero and *not* the
 * default value. Empty means "no opinion", and that must reach the pipeline as
 * `null` so the shipped 0.8 mm thin-wall threshold survives. These tests pin
 * that boundary, plus the nozzle-follows rule that keeps a 1.2 mm FGF nozzle
 * from being analysed against 0.4 mm assumptions.
 */
import { beforeEach, describe, it, expect } from 'vitest';
import {
  EMPTY_PRINT_SETTINGS_DRAFT,
  PRINT_SETTING_FIELDS,
  SLICED_FILE_IMPORT_FIELDS,
  applySlicedFileSettings,
  clearSlicedFileOrigin,
  composePrintSettings,
  isDraftEmpty,
  readPrintSettingsDraft,
  readPrintSettingsOrigins,
  readSlicedFileOrigin,
  resolveFieldValue,
  writePrintSettingsDraft,
  type PrintSettingsDraft,
} from '@/lib/printSettingsPrefs';
import type { SlicedFilePrintSettings } from '@/analysis/slicedFileParams';
import { DEFAULT_PRINT_SETTINGS, validatePrintSettings } from '@shared/domain/printSettings';

/** The 'node' test environment has no localStorage; the prefs layer only uses it lazily. */
function installLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const stub = {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: stub,
    configurable: true,
    writable: true,
  });
  return store;
}

function draftOf(partial: Partial<PrintSettingsDraft>): PrintSettingsDraft {
  return { ...EMPTY_PRINT_SETTINGS_DRAFT, ...partial };
}

describe('empty draft', () => {
  it('is recognised as empty and composes to null, not to defaults', () => {
    expect(isDraftEmpty(EMPTY_PRINT_SETTINGS_DRAFT)).toBe(true);
    // null is the signal the pipeline uses to keep its existing behaviour.
    expect(composePrintSettings(EMPTY_PRINT_SETTINGS_DRAFT)).toBeNull();
  });

  it('stops being empty as soon as one field is stated', () => {
    for (const field of PRINT_SETTING_FIELDS) {
      const draft = draftOf({ [field]: field === 'infillPercent' ? 25 : 0.5 });
      expect(isDraftEmpty(draft)).toBe(false);
      expect(composePrintSettings(draft)).not.toBeNull();
    }
  });
});

describe('composePrintSettings', () => {
  it('marks stated fields as user-provided and leaves the rest at defaults', () => {
    const settings = composePrintSettings(draftOf({ lineWidthMm: 0.6 }));
    expect(settings).not.toBeNull();
    expect(settings?.lineWidthMm).toEqual({ value: 0.6, source: 'user' });
    expect(settings?.nozzleDiameterMm).toEqual(DEFAULT_PRINT_SETTINGS.nozzleDiameterMm);
    expect(settings?.layerHeightMm).toEqual(DEFAULT_PRINT_SETTINGS.layerHeightMm);
    expect(settings?.infillPercent).toEqual(DEFAULT_PRINT_SETTINGS.infillPercent);
  });

  it('makes line width follow a stated nozzle', () => {
    // A 1.2 mm bore cannot lay down a 0.4 mm bead; keeping the 0.4 default here
    // would preserve the exact false negative this feature exists to remove.
    const settings = composePrintSettings(draftOf({ nozzleDiameterMm: 1.2 }));
    expect(settings?.lineWidthMm).toEqual({ value: 1.2, source: 'user' });
    expect(validatePrintSettings(settings!).status).toBe('valid');
  });

  it('lets an explicit line width override the nozzle-follows rule', () => {
    const settings = composePrintSettings(draftOf({ nozzleDiameterMm: 0.8, lineWidthMm: 0.6 }));
    expect(settings?.lineWidthMm).toEqual({ value: 0.6, source: 'user' });
  });

  it('accepts a full set that matches a real large-format print', () => {
    const settings = composePrintSettings(
      draftOf({
        nozzleDiameterMm: 1.0,
        lineWidthMm: 1.2,
        layerHeightMm: 0.8,
        infillPercent: 15,
      }),
    );
    expect(settings).not.toBeNull();
    expect(validatePrintSettings(settings!).status).toBe('valid');
  });

  it('rejects a line width far outside the nozzle that produced it', () => {
    // 8 × the bore is not a bead, it is a typo.
    const settings = composePrintSettings(draftOf({ nozzleDiameterMm: 0.4, lineWidthMm: 3.2 }));
    expect(validatePrintSettings(settings!).status).toBe('invalid');
  });
});

describe('resolveFieldValue', () => {
  it('reports the typed value when present', () => {
    expect(resolveFieldValue(draftOf({ layerHeightMm: 0.3 }), 'layerHeightMm')).toBe(0.3);
  });

  it('reports the follow value for an empty line width next to a stated nozzle', () => {
    expect(resolveFieldValue(draftOf({ nozzleDiameterMm: 0.8 }), 'lineWidthMm')).toBe(0.8);
  });

  it('falls back to the shipped default otherwise', () => {
    expect(resolveFieldValue(EMPTY_PRINT_SETTINGS_DRAFT, 'lineWidthMm')).toBe(0.4);
    expect(resolveFieldValue(EMPTY_PRINT_SETTINGS_DRAFT, 'nozzleDiameterMm')).toBe(0.4);
    expect(resolveFieldValue(EMPTY_PRINT_SETTINGS_DRAFT, 'infillPercent')).toBe(20);
  });
});

describe('persistence', () => {
  beforeEach(() => {
    installLocalStorage();
  });

  it('round-trips a partially filled draft', () => {
    writePrintSettingsDraft(draftOf({ nozzleDiameterMm: 0.8, infillPercent: 15 }));
    const restored = readPrintSettingsDraft();
    expect(restored.nozzleDiameterMm).toBe(0.8);
    expect(restored.infillPercent).toBe(15);
    expect(restored.lineWidthMm).toBeNull();
    expect(restored.layerHeightMm).toBeNull();
  });

  it('clears a field instead of persisting zero when it is emptied', () => {
    writePrintSettingsDraft(draftOf({ lineWidthMm: 0.6 }));
    writePrintSettingsDraft(EMPTY_PRINT_SETTINGS_DRAFT);
    const restored = readPrintSettingsDraft();
    // 0 here would silently claim a zero-width bead.
    expect(restored.lineWidthMm).toBeNull();
    expect(isDraftEmpty(restored)).toBe(true);
  });

  it('reads a blank stored string as "not set", never as zero', () => {
    const store = installLocalStorage();
    // Simulates a hand-edited or corrupted pref, or `Number('')` leaking in.
    store.set('3dp.print.lineWidthMm', '');
    expect(readPrintSettingsDraft().lineWidthMm).toBeNull();
  });

  it('survives a storage layer that throws', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: () => {
          throw new Error('denied');
        },
        setItem: () => {
          throw new Error('denied');
        },
        removeItem: () => {
          throw new Error('denied');
        },
      },
      configurable: true,
      writable: true,
    });
    expect(() => writePrintSettingsDraft(draftOf({ lineWidthMm: 0.6 }))).not.toThrow();
    expect(isDraftEmpty(readPrintSettingsDraft())).toBe(true);
  });
});

/**
 * Step 3B: a sliced file may fill the draft, but it is not the user.
 *
 * The rule under test is asymmetric — a file fills blanks and refreshes values
 * that itself supplied, and it never moves a number the user typed by hand.
 */
describe('sliced-file backfill', () => {
  beforeEach(() => {
    installLocalStorage();
  });

  function parsed(over: Partial<SlicedFilePrintSettings> = {}): SlicedFilePrintSettings {
    return {
      nozzleDiameterMm: 0.6,
      lineWidthMm: 0.62,
      layerHeightMM: 0.28,
      infillPercent: 25,
      source: 'gcode',
      sourceDetail: 'parsed from Cura G-code (test)',
      ...over,
    };
  }

  it('fills every blank field it is allowed to fill', () => {
    const result = applySlicedFileSettings(parsed(), 'benchy.gcode');

    expect(result.filled).toEqual([...SLICED_FILE_IMPORT_FIELDS]);
    expect(result.keptManual).toEqual([]);
    expect(result.fileName).toBe('benchy.gcode');

    const draft = readPrintSettingsDraft();
    expect(draft.nozzleDiameterMm).toBe(0.6);
    expect(draft.lineWidthMm).toBe(0.62);
    expect(draft.layerHeightMm).toBe(0.28);
    // The slicer reported 25%, but no field in the panel shows it: filling it
    // would be a number the user can neither read nor clear.
    expect(draft.infillPercent).toBeNull();

    const origin = readSlicedFileOrigin();
    expect(origin?.fileName).toBe('benchy.gcode');
    expect(origin?.format).toBe('gcode');
    expect(origin?.fields).toEqual([...SLICED_FILE_IMPORT_FIELDS]);
  });

  it('leaves infillPercent alone even when the slicer reported one', () => {
    writePrintSettingsDraft(draftOf({ infillPercent: 15 }));

    const result = applySlicedFileSettings(parsed({ infillPercent: 25 }), 'benchy.gcode');

    expect(result.filled).not.toContain('infillPercent');
    expect(result.keptManual).not.toContain('infillPercent');
    // Not "kept because the user typed it" — simply never in play.
    expect(readPrintSettingsDraft().infillPercent).toBe(15);
    expect(readPrintSettingsOrigins().infillPercent).toBe('manual');
    expect(readSlicedFileOrigin()?.fields).not.toContain('infillPercent');
  });

  it('counts only the fields the panel can show', () => {
    // The UI renders "filled {n} field(s)"; n has to match the boxes on screen,
    // including when the draft started empty and infill had no value at all.
    const result = applySlicedFileSettings(parsed(), 'benchy.gcode');

    expect(result.filled).toHaveLength(3);
    expect(readPrintSettingsDraft().infillPercent).toBeNull();
  });

  it('launders sliced-file provenance an older build left on infillPercent', () => {
    const store = installLocalStorage();
    store.set('print.origin.infillPercent', 'sliced-file');
    store.set('print.sliced.infillPercent', '25');
    writePrintSettingsDraft(draftOf({ infillPercent: 25 }));

    expect(readPrintSettingsOrigins().infillPercent).toBe('manual');
    expect(readSlicedFileOrigin()).toBeNull();
  });

  it('never overwrites a field the user typed', () => {
    writePrintSettingsDraft(draftOf({ nozzleDiameterMm: 0.4 }));

    const result = applySlicedFileSettings(parsed(), 'benchy.gcode');

    expect(result.keptManual).toContain('nozzleDiameterMm');
    expect(result.filled).not.toContain('nozzleDiameterMm');
    // The user's 0.4 mm bore stands even though the file says 0.6 mm.
    expect(readPrintSettingsDraft().nozzleDiameterMm).toBe(0.4);
  });

  it('stamps sliced-file only on the fields the file fed', () => {
    writePrintSettingsDraft(draftOf({ nozzleDiameterMm: 0.4 }));
    applySlicedFileSettings(parsed(), 'benchy.gcode');

    const settings = composePrintSettings(readPrintSettingsDraft(), readPrintSettingsOrigins());
    expect(settings?.nozzleDiameterMm).toEqual({ value: 0.4, source: 'user' });
    expect(settings?.lineWidthMm).toEqual({ value: 0.62, source: 'sliced-file' });
    expect(settings?.layerHeightMm).toEqual({ value: 0.28, source: 'sliced-file' });
  });

  it('inherits the nozzle provenance when line width merely follows it', () => {
    // Nozzle from the file, line width left blank -> the followed value is not
    // hand input either, so it must not be reported as the user's choice.
    applySlicedFileSettings(parsed({ lineWidthMm: undefined }), 'benchy.gcode');

    const settings = composePrintSettings(readPrintSettingsDraft(), readPrintSettingsOrigins());
    expect(settings?.lineWidthMm).toEqual({ value: 0.6, source: 'sliced-file' });
  });

  it('drops the label the moment the user edits that field', () => {
    applySlicedFileSettings(parsed(), 'benchy.gcode');

    const edited = { ...readPrintSettingsDraft(), lineWidthMm: 0.5 };
    writePrintSettingsDraft(edited);

    const origin = readSlicedFileOrigin();
    expect(origin?.fields).not.toContain('lineWidthMm');
    expect(origin?.fields).toContain('nozzleDiameterMm');

    const settings = composePrintSettings(readPrintSettingsDraft(), readPrintSettingsOrigins());
    expect(settings?.lineWidthMm).toEqual({ value: 0.5, source: 'user' });
  });

  it('keeps the panel labelled while any field still comes from a file', () => {
    applySlicedFileSettings(parsed(), 'benchy.gcode');
    writePrintSettingsDraft({ ...readPrintSettingsDraft(), lineWidthMm: 0.5 });

    // Clearing an edited field does not resurrect file provenance for it.
    writePrintSettingsDraft({ ...readPrintSettingsDraft(), lineWidthMm: null });
    expect(readSlicedFileOrigin()?.fields).not.toContain('lineWidthMm');
  });

  it('keeps a hand-edited value when a second file arrives', () => {
    applySlicedFileSettings(parsed(), 'benchy.gcode');
    writePrintSettingsDraft({ ...readPrintSettingsDraft(), nozzleDiameterMm: 0.8 });

    const result = applySlicedFileSettings(parsed({ nozzleDiameterMm: 0.6 }), 'other.gcode');

    expect(result.keptManual).toContain('nozzleDiameterMm');
    expect(readPrintSettingsDraft().nozzleDiameterMm).toBe(0.8);
    // Other fields were refreshed from the new file, so the label moves with it.
    expect(result.fileName).toBe('other.gcode');
    expect(readSlicedFileOrigin()?.fileName).toBe('other.gcode');
  });

  it('refreshes a value that itself came from an earlier file', () => {
    applySlicedFileSettings(parsed(), 'benchy.gcode');

    const result = applySlicedFileSettings(parsed({ nozzleDiameterMm: 0.8 }), 'second.gcode');

    expect(result.filled).toContain('nozzleDiameterMm');
    expect(readPrintSettingsDraft().nozzleDiameterMm).toBe(0.8);
    expect(result.fileName).toBe('second.gcode');
  });

  it('changes nothing when the file yields no parameters', () => {
    writePrintSettingsDraft(draftOf({ nozzleDiameterMm: 0.5 }));

    const result = applySlicedFileSettings(null, 'unreadable.gcode');

    expect(result.filled).toEqual([]);
    expect(readPrintSettingsDraft().nozzleDiameterMm).toBe(0.5);
    expect(readSlicedFileOrigin()).toBeNull();
  });

  it('forgets the file on reset', () => {
    applySlicedFileSettings(parsed(), 'benchy.gcode');

    clearSlicedFileOrigin();
    writePrintSettingsDraft(EMPTY_PRINT_SETTINGS_DRAFT);

    expect(readSlicedFileOrigin()).toBeNull();
    expect(composePrintSettings(readPrintSettingsDraft(), readPrintSettingsOrigins())).toBeNull();
  });

  it('reports no origin before any file has been seen', () => {
    expect(readSlicedFileOrigin()).toBeNull();
    expect(readPrintSettingsOrigins()).toEqual({
      nozzleDiameterMm: 'manual',
      lineWidthMm: 'manual',
      layerHeightMm: 'manual',
      infillPercent: 'manual',
    });
  });
});
