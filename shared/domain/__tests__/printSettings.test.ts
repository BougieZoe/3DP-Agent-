import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRINT_SETTINGS,
  infillFractionToPercent,
  infillPercentToFraction,
  validatePrintSettings,
  type PrintSettings,
} from '../printSettings';

/** A fully-valid settings object; each rule test overrides exactly one field. */
const VALID: PrintSettings = {
  nozzleDiameterMm: { value: 0.4, source: 'default' },
  lineWidthMm: { value: 0.4, source: 'default' },
  layerHeightMm: { value: 0.2, source: 'default' },
  infillPercent: { value: 20, source: 'default' },
};

function overrideValue(field: keyof PrintSettings, value: number): PrintSettings {
  return { ...VALID, [field]: { value, source: 'user' as const } };
}

describe('DEFAULT_PRINT_SETTINGS — mirrors today’s behavior', () => {
  it('ships nozzle 0.4 mm, line width 0.4 mm, layer height 0.2 mm, infill 20 %', () => {
    expect(DEFAULT_PRINT_SETTINGS.nozzleDiameterMm.value).toBe(0.4);
    expect(DEFAULT_PRINT_SETTINGS.lineWidthMm.value).toBe(0.4);
    expect(DEFAULT_PRINT_SETTINGS.layerHeightMm.value).toBe(0.2);
    // 20 % is the 0–100 equivalent of the current 0.2 fraction default.
    expect(DEFAULT_PRINT_SETTINGS.infillPercent.value).toBe(20);
  });

  it('marks every field source as "default" so the UI can never show it as MEASURED', () => {
    expect(DEFAULT_PRINT_SETTINGS.nozzleDiameterMm.source).toBe('default');
    expect(DEFAULT_PRINT_SETTINGS.lineWidthMm.source).toBe('default');
    expect(DEFAULT_PRINT_SETTINGS.layerHeightMm.source).toBe('default');
    expect(DEFAULT_PRINT_SETTINGS.infillPercent.source).toBe('default');
  });

  it('validates as valid', () => {
    expect(validatePrintSettings(DEFAULT_PRINT_SETTINGS)).toEqual({ status: 'valid' });
  });
});

describe('validatePrintSettings — empty / unknown case (never coerced)', () => {
  it('returns unknown for an empty object', () => {
    const result = validatePrintSettings({});
    expect(result.status).toBe('unknown');
    if (result.status === 'unknown') {
      expect(result.reason.ruleId).toBe('print-settings/required');
      expect(result.reason.field).toBe('nozzleDiameterMm');
      expect(result.reason.allowedRange).toEqual({ kind: 'present' });
    }
  });

  it('returns unknown for a partially-populated object, naming the first missing field', () => {
    const partial: Partial<PrintSettings> = { ...VALID };
    delete partial.infillPercent;
    const result = validatePrintSettings(partial);
    expect(result.status).toBe('unknown');
    if (result.status === 'unknown') {
      expect(result.reason.ruleId).toBe('print-settings/required');
      expect(result.reason.field).toBe('infillPercent');
    }
  });

  it('returns unknown for null / non-object input', () => {
    expect(validatePrintSettings(null).status).toBe('unknown');
    expect(validatePrintSettings(undefined).status).toBe('unknown');
    expect(validatePrintSettings('0.4').status).toBe('unknown');
  });
});

describe('validatePrintSettings — one test per rule', () => {
  it('rule nozzle-positive: rejects a negative nozzle diameter', () => {
    const result = validatePrintSettings(overrideValue('nozzleDiameterMm', -0.4));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/nozzle-positive');
      expect(result.reason.field).toBe('nozzleDiameterMm');
      expect(result.reason.value).toBe(-0.4);
      expect(result.reason.allowedRange).toEqual({ kind: 'positive' });
    }
  });

  it('rule nozzle-positive: rejects a zero nozzle diameter', () => {
    const result = validatePrintSettings(overrideValue('nozzleDiameterMm', 0));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/nozzle-positive');
      expect(result.reason.field).toBe('nozzleDiameterMm');
    }
  });

  it('rule nozzle-positive: rejects a non-finite (NaN) nozzle diameter', () => {
    const result = validatePrintSettings(overrideValue('nozzleDiameterMm', Number.NaN));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/nozzle-positive');
      expect(result.reason.value).toBeNaN();
    }
  });

  it('rule line-width-positive: rejects a negative line width', () => {
    const result = validatePrintSettings(overrideValue('lineWidthMm', -0.4));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/line-width-positive');
      expect(result.reason.field).toBe('lineWidthMm');
      expect(result.reason.allowedRange).toEqual({ kind: 'positive' });
    }
  });

  it('rule line-width-positive: rejects a zero line width', () => {
    const result = validatePrintSettings(overrideValue('lineWidthMm', 0));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/line-width-positive');
      expect(result.reason.field).toBe('lineWidthMm');
    }
  });

  it('rule layer-height-positive: rejects a negative layer height', () => {
    const result = validatePrintSettings(overrideValue('layerHeightMm', -0.2));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/layer-height-positive');
      expect(result.reason.field).toBe('layerHeightMm');
      expect(result.reason.allowedRange).toEqual({ kind: 'positive' });
    }
  });

  it('rule layer-height-positive: rejects a zero layer height', () => {
    const result = validatePrintSettings(overrideValue('layerHeightMm', 0));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/layer-height-positive');
      expect(result.reason.field).toBe('layerHeightMm');
    }
  });

  it('rule infill-interval: rejects a negative infill percent', () => {
    const result = validatePrintSettings(overrideValue('infillPercent', -1));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/infill-interval');
      expect(result.reason.field).toBe('infillPercent');
      expect(result.reason.value).toBe(-1);
      expect(result.reason.allowedRange).toEqual({ kind: 'interval', min: 0, max: 100 });
    }
  });

  it('rule infill-interval: rejects an infill percent above 100', () => {
    const result = validatePrintSettings(overrideValue('infillPercent', 101));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/infill-interval');
      expect(result.reason.field).toBe('infillPercent');
      expect(result.reason.value).toBe(101);
    }
  });

  it('rule infill-interval: accepts the inclusive boundaries 0 and 100', () => {
    expect(validatePrintSettings(overrideValue('infillPercent', 0)).status).toBe('valid');
    expect(validatePrintSettings(overrideValue('infillPercent', 100)).status).toBe('valid');
  });

  it('rule line-width-vs-nozzle: rejects a line width wildly different from the nozzle', () => {
    const result = validatePrintSettings(overrideValue('lineWidthMm', 2.0));
    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.reason.ruleId).toBe('print-settings/line-width-vs-nozzle');
      expect(result.reason.field).toBe('lineWidthMm');
      expect(result.reason.value).toBe(2.0);
      expect(result.reason.allowedRange).toEqual({
        kind: 'factor-interval',
        base: 'nozzleDiameterMm',
        minFactor: 0.5,
        maxFactor: 2.0,
      });
    }
  });

  it('rule line-width-vs-nozzle: accepts the inclusive 0.5× and 2.0× boundaries', () => {
    // nozzle 0.4 → allowed band [0.2, 0.8]
    expect(validatePrintSettings(overrideValue('lineWidthMm', 0.2)).status).toBe('valid');
    expect(validatePrintSettings(overrideValue('lineWidthMm', 0.8)).status).toBe('valid');
  });

  it('rule line-width-vs-nozzle: a 0.8 mm nozzle widens the allowed band', () => {
    // nozzle 0.8 → allowed band [0.4, 1.6]; 0.8 line width is legal there
    const wider: PrintSettings = {
      ...VALID,
      nozzleDiameterMm: { value: 0.8, source: 'user' },
      lineWidthMm: { value: 0.8, source: 'user' },
    };
    expect(validatePrintSettings(wider).status).toBe('valid');
  });
});

describe('infill unit conversion — the single 0–1 ↔ 0–100 conversion point', () => {
  it('converts a legacy 0–1 fraction to percent', () => {
    expect(infillFractionToPercent(0.2)).toBe(20);
    expect(infillFractionToPercent(0.25)).toBe(25);
    expect(infillFractionToPercent(0)).toBe(0);
    expect(infillFractionToPercent(1)).toBe(100);
  });

  it('converts a percent back to a legacy 0–1 fraction', () => {
    expect(infillPercentToFraction(20)).toBeCloseTo(0.2, 10);
    expect(infillPercentToFraction(0)).toBe(0);
    expect(infillPercentToFraction(100)).toBe(1);
  });
});
