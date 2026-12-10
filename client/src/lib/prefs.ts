/**
 * Typed localStorage wrapper for UI preferences that must survive a reload.
 *
 * Why: language, material and source units are part of the *analysis setup*,
 * not per-session state. They were plain useState, so every refresh reset a
 * Japanese user to English and a PETG user to PLA — then silently re-ran the
 * analysis with the wrong assumptions.
 *
 * Never throws: private-mode Safari and quota errors must not break render.
 */
const PREFIX = '3dp.';

export function readPref<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw !== null && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch {
    /* storage unavailable — fall through */
  }
  return fallback;
}

export function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch {
    /* storage unavailable or full — preferences simply won't persist */
  }
}

/**
 * Number variant of {@link readPref}, for measurements rather than enums.
 *
 * Why a separate function instead of reusing readPref: `Number('')` is `0`, so a
 * blank print-parameter field would silently become "zero millimetres" — a
 * physically impossible line width that would disable the thin-wall check. Here
 * blank, absent, unparsable and non-finite all collapse to `null`, and `null`
 * means "unset — use the shipped default".
 */
export function readNumberPref(key: string): number | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null || raw.trim() === '') return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Persist a numeric preference; `null` removes the key (back to unset). */
export function writeNumberPref(key: string, value: number | null): void {
  try {
    if (value === null) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, String(value));
  } catch {
    /* storage unavailable or full — preferences simply won't persist */
  }
}

/**
 * Free-text variant of {@link readPref}, for values that are not a closed enum
 * (e.g. the name of the sliced file a parameter was read from).
 *
 * Blank, absent or unreadable all collapse to `null`, so a cleared value can
 * never leak into the UI as an empty label.
 */
export function readTextPref(key: string): string | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return null;
    const trimmed = raw.trim();
    return trimmed === '' ? null : trimmed;
  } catch {
    return null;
  }
}

/** Remove a preference entirely (used when provenance is revoked). */
export function removePref(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* storage unavailable — nothing to clean up */
  }
}
