/**
 * Client-side presence-tier resolver.
 *
 * Contract rule: the server tier is a CEILING. Local storage may lower what the
 * user sees, never raise it — an `off` server cannot be overridden by a browser
 * cookie. This keeps the kill switch honest even against an operator who forgets
 * to turn env vars back after testing.
 *
 * Storage key deliberately namespaced so other experiments stay independent.
 */

import { useState, useEffect, useCallback } from 'react';

const FEATURES_KEY = '/api/config/features';
const LAB_OPT_IN_KEY = '3dp-agent-photo-cad-lab-opt-in';

export type Tier = 'off' | 'lab' | 'copilot';

const TIERS: readonly Tier[] = ['off', 'lab', 'copilot'];

interface FeaturesResponse {
  photoToCad?: { tier?: string };
}

/**
 * Resolve the effective tier seen by the current session.
 *
 *   1. Read server tier from GET /api/config/features (no-store).
 *   2. If server == lab AND the user has not opted in locally -> treat as off.
 *   3. Otherwise return the server value verbatim.
 *
 * Returns undefined while fetching; callers must handle loading state.
 */
interface ResolveOpts {
  /** Override the local opt-in flag (useful for testing outside browsers). */
  optIn?: boolean;
}

/**
 * Read the raw tier the server advertises, without any client-side downgrade.
 * Returns undefined when the endpoint is unavailable or the value is
 * unrecognised — both cases must fail closed (invisible, not "assume on").
 */
export async function resolveServerTier(): Promise<Tier | undefined> {
  try {
    const res = await fetch(FEATURES_KEY);
    if (!res.ok) {
      // A dead endpoint means the capability isn't available right now —
      // fall back to invisible rather than crashing the page.
      console.warn('[features] GET /api/config/features returned non-200');
      return undefined;
    }
    // A 200 is not proof of the contract: a dev server or an SPA fallback can
    // answer with index.html, and res.json() would then reject into the catch
    // below under a misleading "failed to load" message. Checking the media type
    // first keeps the log honest about what actually went wrong.
    const contentType = res.headers?.get?.('content-type') ?? '';
    if (!contentType.toLowerCase().includes('json')) {
      console.warn(
        `[features] ${FEATURES_KEY} answered with "${contentType || 'no content-type'}" instead of JSON`,
      );
      return undefined;
    }

    const body = (await res.json()) as FeaturesResponse;
    const rawTier = typeof body?.photoToCad?.tier === 'string' ? body.photoToCad.tier : '';
    if (!TIERS.includes(rawTier as Tier)) {
      // Shouldn't happen given server-side validation, but fail closed anyway.
      console.warn(`[features] unrecognised tier "${rawTier}" from server`);
      return undefined;
    }
    return rawTier as Tier;
  } catch {
    console.warn('[features] failed to load config/features');
    return undefined;
  }
}

/**
 * Pure downgrade rule, kept separate from fetching so the UI can recompute
 * instantly when the user flips the lab opt-in — no round trip needed.
 *
 * The server tier is the ceiling: `off` and `copilot` pass straight through,
 * `lab` collapses to `off` unless the user opted in.
 */
export function computeEffectiveTier(
  serverTier: Tier | undefined,
  optIn: boolean,
): Tier | undefined {
  if (serverTier === undefined) return undefined;
  if (serverTier === 'off') return 'off';
  if (serverTier === 'copilot') return 'copilot';
  return optIn ? 'lab' : 'off';
}

/**
 * Resolve the effective tier seen by the current session: fetch the ceiling,
 * then apply the local downgrade.
 */
export async function resolveEffectiveTier(
  opts?: ResolveOpts,
): Promise<Tier | undefined> {
  const serverTier = await resolveServerTier();
  const optIn = typeof opts?.optIn === 'boolean' ? opts.optIn : getLabOptIn();
  return computeEffectiveTier(serverTier, optIn);
}

/**
 * Resolve a Storage instance for the lab opt-in.
 *
 * Browsers expose `window.localStorage`, but test/node environments may only
 * publish `globalThis.localStorage` (vitest's setup installs a mock there).
 * Accessing either can also throw — Safari private mode, disabled cookies,
 * opaque origins — so the getter itself is guarded and any failure degrades to
 * "no storage", which the callers treat as fail-closed (lab stays hidden).
 */
function getOptInStorage(): Storage | undefined {
  // The reads are lazy and each one is wrapped individually: the *property
  // access* itself can throw (Safari private mode, disabled cookies, opaque
  // origins), not just the method calls. A throwing source must degrade to the
  // next candidate rather than propagate into render.
  const sources: Array<() => unknown> = [
    () => (typeof window !== 'undefined' ? (window as { localStorage?: unknown }).localStorage : undefined),
    () => (typeof globalThis !== 'undefined' ? (globalThis as { localStorage?: unknown }).localStorage : undefined),
  ];

  for (const read of sources) {
    try {
      const candidate = read();
      if (
        candidate
        && typeof (candidate as Storage).getItem === 'function'
        && typeof (candidate as Storage).setItem === 'function'
        && typeof (candidate as Storage).removeItem === 'function'
      ) {
        return candidate as Storage;
      }
    } catch {
      // This source is unreadable -> try the next one.
    }
  }
  return undefined;
}

/** Current local opt-in state. False when no storage is reachable (fail closed). */
export function getLabOptIn(): boolean {
  const storage = getOptInStorage();
  if (!storage) return false;
  try {
    return !!storage.getItem(LAB_OPT_IN_KEY);
  } catch {
    // A throwing read means we cannot prove the user opted in -> hide the lab.
    return false;
  }
}

/**
 * Toggle the lab opt-in flag. Only meaningful when the server tier is lab.
 * Always succeeds silently — side effects are cheap enough to retry.
 */
export function setLabOptIn(enabled: boolean): void {
  const storage = getOptInStorage();
  if (!storage) return;
  try {
    if (enabled) {
      storage.setItem(LAB_OPT_IN_KEY, '1');
    } else {
      storage.removeItem(LAB_OPT_IN_KEY);
    }
  } catch {
    // Quota / disabled storage: the in-memory hook state still reflects the
    // intent for this session, so a failed write must not throw into React.
  }
}

/**
 * Full feature state for components that need to render the opt-in control.
 *
 * The fetch resolves once on mount; flipping the opt-in recomputes the
 * effective tier locally, so the UI never waits on the network to respond.
 */
export interface FeatureState {
  /** What the server advertises — the ceiling. */
  serverTier: Tier | undefined;
  /** What the user actually gets once the local downgrade is applied. */
  effectiveTier: Tier | undefined;
  /** Whether the user has opted into the lab program. */
  optIn: boolean;
  /** Toggle the opt-in; recomputes effectiveTier without a refetch. */
  setOptIn: (enabled: boolean) => void;
}

export function useFeatureState(_key: string): FeatureState {
  const [serverTier, setServerTier] = useState<Tier | undefined>(undefined);
  const [optIn, setOptInState] = useState<boolean>(() => getLabOptIn());

  useEffect(() => {
    let cancelled = false;
    resolveServerTier().then((resolved) => {
      if (!cancelled) setServerTier(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setOptIn = useCallback((enabled: boolean) => {
    setLabOptIn(enabled);
    setOptInState(enabled);
  }, []);

  return {
    serverTier,
    effectiveTier: computeEffectiveTier(serverTier, optIn),
    optIn,
    setOptIn,
  };
}

/**
 * Convenience hook for read-only call sites that only care about presence.
 * Callers treat undefined as "not yet resolved" (rendered as off).
 */
export function useFeature(key: string): Tier | undefined {
  return useFeatureState(key).effectiveTier;
}
