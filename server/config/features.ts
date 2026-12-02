/**
 * Runtime feature configuration — the server is the single source of truth.
 *
 * Why a runtime endpoint instead of `VITE_*` build-time flags: a feature that
 * can only be turned off by rebuilding and redeploying the client is not a kill
 * switch. The Photo-to-CAD presence tier is read from the environment at process
 * start and served over `GET /api/config/features`, so deploy and release stay
 * decoupled — rolling the feature back is an env change plus a restart, not a
 * rollback of the shipped bundle.
 *
 * The tier is deliberately NOT a boolean. A binary flag forces the worst choice
 * on a feature whose failure mode is silent (wrong scale -> wrong part): either
 * it is invisible, or it is presented as trustworthy. See
 * `docs/capability-open-standard-contract.md` for the capability contract this
 * flag gates.
 *
 *   off      entry point invisible — behaviourally identical to a build without it
 *   lab      visible but de-emphasised ("lab / in progress"); output lands in
 *            draft only and never writes a user model
 *   copilot  always visible, explicitly requires confirmation; output is draft
 *            geometry plus provenance for the scale source
 *
 * Client rule (implemented client-side, later): the server tier is a CEILING.
 * A local opt-in may lower what the user sees, never raise it — an `off` server
 * cannot be overridden by local storage.
 */

import { logger } from '../logger';

export const PHOTO_TO_CAD_TIERS = ['off', 'lab', 'copilot'] as const;

export type PhotoToCadTier = (typeof PHOTO_TO_CAD_TIERS)[number];

/** Env var name. Changing this is a breaking operational change — keep stable. */
export const PHOTO_TO_CAD_TIER_ENV = 'PHOTO_TO_CAD_TIER';

/**
 * Unset means `lab`: the feature is opt-in on the client (hidden until the user
 * enables the lab switch), so shipping the code is not the same as showing it.
 */
export const DEFAULT_PHOTO_TO_CAD_TIER: PhotoToCadTier = 'lab';

/**
 * Where the effective tier came from. Diagnostics only — never sent to clients.
 *
 *   env      read from a valid PHOTO_TO_CAD_TIER value
 *   default  env not set (or empty) -> DEFAULT_PHOTO_TO_CAD_TIER
 *   invalid  env set to something unrecognised -> `off` (fail closed) + warning
 */
export type PhotoToCadTierSource = 'env' | 'default' | 'invalid';

export interface PhotoToCadFeature {
  tier: PhotoToCadTier;
  source: PhotoToCadTierSource;
  /** Raw env value as seen, trimmed; null when unset or empty. Diagnostics only. */
  raw: string | null;
}

export interface FeatureConfig {
  photoToCad: PhotoToCadFeature;
}

/** Public wire shape for `GET /api/config/features`. Keep it minimal on purpose. */
export interface FeaturesPayload {
  photoToCad: { tier: PhotoToCadTier };
}

export function isPhotoToCadTier(value: unknown): value is PhotoToCadTier {
  return (
    typeof value === 'string' &&
    (PHOTO_TO_CAD_TIERS as readonly string[]).includes(value)
  );
}

/**
 * Resolve the tier from a raw env value.
 *
 * Pure and total — never throws, always returns a usable tier:
 *   - unset / empty / whitespace  -> default (`lab`), source `default`
 *   - recognised value            -> that value, source `env`
 *   - anything else               -> `off`, source `invalid`
 *
 * The last case fails closed on purpose. A typo (`PHOTO_TO_CAD_TIER=cpilot`)
 * must not silently leave the feature in a mode the operator did not choose;
 * if we cannot understand the instruction, the safe reading is "do not expose
 * something whose wrong answers look like right answers".
 */
export function resolvePhotoToCadTier(
  rawValue: string | null | undefined,
): PhotoToCadFeature {
  const raw = typeof rawValue === 'string' ? rawValue.trim() : '';

  if (!raw) {
    return { tier: DEFAULT_PHOTO_TO_CAD_TIER, source: 'default', raw: null };
  }

  const normalised = raw.toLowerCase();
  if (isPhotoToCadTier(normalised)) {
    return { tier: normalised, source: 'env', raw };
  }

  return { tier: 'off', source: 'invalid', raw };
}

export function resolveFeatureConfig(
  env: NodeJS.ProcessEnv = process.env,
): FeatureConfig {
  return {
    photoToCad: resolvePhotoToCadTier(env[PHOTO_TO_CAD_TIER_ENV]),
  };
}

/**
 * Parse once at module load, not per request: the tier cannot change without a
 * process restart, and a misconfigured env should warn once instead of on every
 * poll of the endpoint.
 */
let cachedConfig: FeatureConfig | null = null;

export function getFeatureConfig(): FeatureConfig {
  if (!cachedConfig) {
    cachedConfig = resolveFeatureConfig();

    const { photoToCad } = cachedConfig;
    if (photoToCad.source === 'invalid') {
      logger.warn('Unrecognised PHOTO_TO_CAD_TIER — falling back to "off"', {
        context: 'features',
        metadata: {
          received: photoToCad.raw,
          expected: PHOTO_TO_CAD_TIERS.join(' | '),
        },
      });
    } else {
      logger.info(`Feature tier photoToCad=${photoToCad.tier}`, {
        context: 'features',
        metadata: { source: photoToCad.source },
      });
    }
  }

  return cachedConfig;
}

/** Strip diagnostics; hand clients only what the contract promises. */
export function toFeaturesPayload(config: FeatureConfig): FeaturesPayload {
  return { photoToCad: { tier: config.photoToCad.tier } };
}

/** Test seam — drop the memoised config so a different env can be read. */
export function resetFeatureConfigCache(): void {
  cachedConfig = null;
}
