/**
 * Display formatting tests.
 *
 * The estimate card quoted `832 mm² × 0.19999999701976778 mm`: a correct
 * computation ruined by printing a binary float verbatim. Precision here is a
 * presentation choice, so it is pinned by tests rather than trusted to look
 * right in a browser.
 */
import { describe, it, expect } from 'vitest';
import {
  formatAreaMm2,
  formatAssumptionParams,
  formatLengthMm,
  formatMinutes,
  formatVolumeMm3,
  toDisplayNumber,
} from '../metricFormat';

describe('formatLengthMm', () => {
  it('rounds offset binary noise away instead of printing the tail', () => {
    expect(formatLengthMm(0.19999999701976778)).toBe('0.2');
    expect(formatLengthMm(0.20000000000000004)).toBe('0.2');
  });

  it('keeps up to three decimals and trims trailing zeros', () => {
    expect(formatLengthMm(0.4)).toBe('0.4');
    expect(formatLengthMm(0.85)).toBe('0.85');
    expect(formatLengthMm(0.125)).toBe('0.125');
    expect(formatLengthMm(1)).toBe('1');
    expect(formatLengthMm(12.5)).toBe('12.5');
  });

  it('never renders a non-finite reading as a number', () => {
    expect(formatLengthMm(Number.NaN)).toBe('—');
    expect(formatLengthMm(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('formatAreaMm2 and formatVolumeMm3', () => {
  it('treats areas as whole millimetres squared, or one decimal when small', () => {
    expect(formatAreaMm2(832)).toBe('832');
    expect(formatAreaMm2(832.44)).toBe('832.4');
    expect(formatAreaMm2(8.25)).toBe('8.3');
  });

  it('scales volume precision with magnitude', () => {
    expect(formatVolumeMm3(160)).toBe('160');
    expect(formatVolumeMm3(8000.4)).toBe('8000');
    expect(formatVolumeMm3(9.25)).toBe('9.3');
    expect(formatVolumeMm3(0.5)).toBe('0.5');
  });
});

describe('formatMinutes', () => {
  it('keeps one decimal for short prints and rounds long ones', () => {
    expect(formatMinutes(1.7000000000000002)).toBe('1.7');
    expect(formatMinutes(5)).toBe('5');
    expect(formatMinutes(104.4)).toBe('104');
  });
});

describe('toDisplayNumber', () => {
  it('leaves integers alone so counts and triangle totals stay exact', () => {
    expect(toDisplayNumber(12)).toBe(12);
    expect(toDisplayNumber(832)).toBe(832);
  });

  it('shortens fractional values while staying a number for interpolation', () => {
    expect(toDisplayNumber(0.19999999701976778)).toBe(0.2);
    expect(toDisplayNumber(1234.5678)).toBe(1235);
  });
});

describe('formatAssumptionParams', () => {
  it('formats every numeric parameter and passes strings through', () => {
    expect(
      formatAssumptionParams({ areaMm2: 832, deltaMm: 0.19999999701976778, model: 'volume' }),
    ).toEqual({ areaMm2: 832, deltaMm: 0.2, model: 'volume' });
  });

  it('formats length-bearing parameters as lengths, not raw floats', () => {
    expect(formatAssumptionParams({ fromMm: 0.4000000000000001, toMm: 0.8 })).toEqual({
      fromMm: 0.4,
      toMm: 0.8,
    });
  });
});
