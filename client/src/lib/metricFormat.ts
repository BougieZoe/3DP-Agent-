/**
 * Display formatting for measured and estimated numbers.
 *
 * Measurements arrive as raw doubles. `0.19999999701976778` is what 0.2 looks
 * like after a float round-trip, and printing it verbatim tells the user the
 * estimator is broken rather than precise. Every number that reaches the UI
 * goes through here, so the same value reads the same way in the estimate
 * summary, in the assumptions, and in the before/after diff.
 *
 * These are *display* helpers only: nothing here feeds a measurement, a gate,
 * or a stored value.
 */

function trimTrailingZeros(text: string): string {
  if (!text.includes('.')) return text;
  return text.replace(/0+$/, '').replace(/\.$/, '');
}

function isUsable(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Lengths in mm: two to three decimals, trailing zeros dropped (`0.2`, not `0.20`). */
export function formatLengthMm(value: number | null | undefined): string {
  if (!isUsable(value)) return '—';
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 1 : abs >= 10 ? 2 : 3;
  return trimTrailingZeros(value.toFixed(digits));
}

/** Areas in mm²: whole numbers, or one decimal when the value is small. */
export function formatAreaMm2(value: number | null | undefined): string {
  if (!isUsable(value)) return '—';
  const digits = Math.abs(value) >= 1000 ? 0 : 1;
  return trimTrailingZeros(value.toFixed(digits));
}

/** Volumes in mm³: whole numbers when large, one decimal mid-range, two when tiny. */
export function formatVolumeMm3(value: number | null | undefined): string {
  if (!isUsable(value)) return '—';
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 1 : 2;
  return trimTrailingZeros(value.toFixed(digits));
}

/** Durations in minutes: one decimal, whole minutes once the value is large. */
export function formatMinutes(value: number | null | undefined): string {
  if (!isUsable(value)) return '—';
  const digits = Math.abs(value) >= 100 ? 0 : 1;
  return trimTrailingZeros(value.toFixed(digits));
}

/**
 * Coerce one interpolated template parameter into a printable number.
 *
 * Ratios keep three decimals (0.333 of the surface is meaningful); anything
 * longer is arithmetic noise. Used as the last line of defence before a value
 * is interpolated into a translated sentence.
 */
export function toDisplayNumber(value: number): number {
  if (!Number.isFinite(value)) return value;
  if (Number.isInteger(value)) return value;
  return Number(Math.abs(value) >= 1000 ? value.toFixed(0) : value.toFixed(3));
}

/** Same coercion, applied to a whole parameter bag. Strings pass through. */
export function formatAssumptionParams(
  params: Record<string, number | string> | undefined,
): Record<string, number | string> | undefined {
  if (!params) return params;
  const out: Record<string, number | string> = {};
  for (const [key, value] of Object.entries(params)) {
    out[key] = typeof value === 'number' ? toDisplayNumber(value) : value;
  }
  return out;
}
