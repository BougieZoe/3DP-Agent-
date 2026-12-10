/**
 * Print settings → thin-wall threshold.
 *
 * Guards the one line of arithmetic the whole feature rests on:
 * effective thin-wall threshold = 2 × line width.
 *
 * Two things are worth protecting here beyond the multiplication itself:
 *
 *  1. Silence is safe. No settings (or default settings) must return the very
 *     same thresholds object, so every existing snapshot, cache entry and
 *     report stays byte-identical until a user actually states a line width.
 *  2. Nothing is mutated. The threshold table is shared by every module in the
 *     pipeline; a function that edited it in place would leak one user's line
 *     width into the next analysis in the same session.
 */
import { describe, it, expect } from 'vitest';
import { getThresholds } from '@/analysis/thresholds';
import {
  THIN_WALL_LINE_WIDTH_FACTOR,
  applyPrintSettingsToThresholds,
  effectiveThinWallMm,
  printSettingsFingerprint,
  printSettingsLabel,
} from '@/analysis/printSettingsThresholds';
import { DEFAULT_PRINT_SETTINGS, type PrintSettings } from '@shared/domain/printSettings';

function withLineWidth(
  lineWidth: number,
  source: 'user' | 'sliced-file' | 'default' = 'user',
): PrintSettings {
  return { ...DEFAULT_PRINT_SETTINGS, lineWidthMm: { value: lineWidth, source } };
}

describe('thin-wall threshold baseline', () => {
  it('ships 0.8 mm, which is exactly 2 × the default 0.4 mm line width', () => {
    expect(getThresholds().wallThickness.thinWallMm).toBe(0.8);
    expect(THIN_WALL_LINE_WIDTH_FACTOR).toBe(2);
    expect(DEFAULT_PRINT_SETTINGS.lineWidthMm.value).toBe(0.4);
    expect(THIN_WALL_LINE_WIDTH_FACTOR * DEFAULT_PRINT_SETTINGS.lineWidthMm.value).toBe(0.8);
  });
});

describe('applyPrintSettingsToThresholds', () => {
  it('returns the original table when no settings were stated', () => {
    const thresholds = getThresholds();
    expect(applyPrintSettingsToThresholds(thresholds, null)).toBe(thresholds);
    expect(applyPrintSettingsToThresholds(thresholds, undefined)).toBe(thresholds);
  });

  it('returns the original table when the settings agree with the shipped default', () => {
    const thresholds = getThresholds();
    // 2 × 0.4 = 0.8 — same number, so callers keep object identity and caches
    // keyed on the object stay valid.
    expect(applyPrintSettingsToThresholds(thresholds, DEFAULT_PRINT_SETTINGS)).toBe(thresholds);
  });

  it('widens the threshold for a wider bead (large-format FGF)', () => {
    const thresholds = getThresholds();
    const wide = applyPrintSettingsToThresholds(thresholds, withLineWidth(0.8));
    expect(wide.wallThickness.thinWallMm).toBe(1.6);
    // The rest of the wall-thickness tuning and every other threshold group
    // must survive untouched — only one number moves.
    expect(wide.wallThickness.rayDistanceDiagonalFactor).toBe(
      thresholds.wallThickness.rayDistanceDiagonalFactor,
    );
    expect(wide.wallThickness.maxSamples).toBe(thresholds.wallThickness.maxSamples);
    expect(wide.overhangThresholdDeg).toBe(thresholds.overhangThresholdDeg);
  });

  it('narrows the threshold for a fine bead (small nozzle)', () => {
    const narrow = applyPrintSettingsToThresholds(getThresholds(), withLineWidth(0.25));
    expect(narrow.wallThickness.thinWallMm).toBe(0.5);
  });

  it('never mutates the supplied table', () => {
    const thresholds = getThresholds();
    const before = thresholds.wallThickness.thinWallMm;
    applyPrintSettingsToThresholds(thresholds, withLineWidth(0.8));
    expect(thresholds.wallThickness.thinWallMm).toBe(before);
    expect(before).toBe(0.8);
  });

  it('ignores line widths that cannot produce an honest threshold', () => {
    const thresholds = getThresholds();
    for (const bogus of [Number.NaN, Number.POSITIVE_INFINITY, 0, -0.4]) {
      const applied = applyPrintSettingsToThresholds(thresholds, withLineWidth(bogus));
      expect(applied.wallThickness.thinWallMm).toBe(0.8);
    }
  });
});

describe('effectiveThinWallMm', () => {
  it('falls back to the table value when settings are absent', () => {
    const thresholds = getThresholds();
    expect(effectiveThinWallMm(null, thresholds)).toBe(0.8);
    expect(effectiveThinWallMm(undefined, thresholds)).toBe(0.8);
  });

  it('is 2 × line width when settings are present', () => {
    expect(effectiveThinWallMm(withLineWidth(0.6), getThresholds())).toBe(1.2);
    expect(effectiveThinWallMm(withLineWidth(0.4), getThresholds())).toBe(0.8);
  });
});

describe('provenance label', () => {
  it('says nothing when the user said nothing', () => {
    expect(printSettingsLabel(null)).toBeNull();
    expect(printSettingsLabel(undefined)).toBeNull();
  });

  it('names the line width and where it came from', () => {
    expect(printSettingsLabel(DEFAULT_PRINT_SETTINGS)).toBe('line 0.4mm (default)');
    expect(printSettingsLabel(withLineWidth(0.6, 'user'))).toBe('line 0.6mm (user)');
    expect(printSettingsLabel(withLineWidth(0.6, 'sliced-file'))).toBe('line 0.6mm (sliced-file)');
  });
});

describe('fingerprint', () => {
  it('is the literal string "default" when no settings were stated', () => {
    expect(printSettingsFingerprint(null)).toBe('default');
    expect(printSettingsFingerprint(undefined)).toBe('default');
  });

  it('encodes every parameter that changes analysis output', () => {
    expect(printSettingsFingerprint(DEFAULT_PRINT_SETTINGS)).toBe('n0.4/lw0.4/lh0.2/inf20');
    expect(printSettingsFingerprint(withLineWidth(0.6))).toBe('n0.4/lw0.6/lh0.2/inf20');
  });

  it('ignores provenance, so a relabelled value reuses the cached analysis', () => {
    // Same numbers typed by the user vs parsed from a sliced file describe the
    // same physical print. Keying the cache on the label would throw away a
    // valid result (and re-run the pipeline) for no reason.
    expect(printSettingsFingerprint(withLineWidth(0.6, 'user'))).toBe(
      printSettingsFingerprint(withLineWidth(0.6, 'sliced-file')),
    );
  });

  it('changes when the line width changes, so stale results are never reused', () => {
    expect(printSettingsFingerprint(withLineWidth(0.4))).not.toBe(
      printSettingsFingerprint(withLineWidth(0.6)),
    );
  });
});
