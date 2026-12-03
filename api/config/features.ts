/**
 * Vercel serverless function for GET /api/config/features
 *
 * Runtime presence-tier endpoint. The client asks this before it decides whether
 * to render the Photo → CAD entry at all, so a missing function means the whole
 * capability is unreachable in production no matter what ships in the bundle.
 * `no-store` is load-bearing: a cached answer defeats the runtime kill switch.
 *
 * Self-contained for Vercel bundling — mirrors server/config/features.ts, the
 * same trade-off as api/jev.ts. The resolution rules are duplicated on purpose,
 * so api/config/features.test.ts drives both implementations across the same env
 * matrix and fails as soon as they disagree.
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';

const PHOTO_TO_CAD_TIERS = ['off', 'lab', 'copilot'] as const;

type PhotoToCadTier = (typeof PHOTO_TO_CAD_TIERS)[number];

const PHOTO_TO_CAD_TIER_ENV = 'PHOTO_TO_CAD_TIER';

const DEFAULT_PHOTO_TO_CAD_TIER: PhotoToCadTier = 'lab';

export function isPhotoToCadTier(value: unknown): value is PhotoToCadTier {
  return (
    typeof value === 'string' &&
    (PHOTO_TO_CAD_TIERS as readonly string[]).includes(value)
  );
}

/**
 * Resolve the tier from a raw env value. Total — never throws.
 *
 *   unset / empty / whitespace  -> default (`lab`)
 *   recognised value            -> that value
 *   anything else               -> `off` (fail closed on typos)
 */
export function resolvePhotoToCadTier(
  rawValue: string | null | undefined,
): PhotoToCadTier {
  const raw = typeof rawValue === 'string' ? rawValue.trim() : '';

  if (!raw) return DEFAULT_PHOTO_TO_CAD_TIER;

  const normalised = raw.toLowerCase();
  return isPhotoToCadTier(normalised) ? normalised : 'off';
}

/** Public wire shape. Deliberately minimal: tier only, no diagnostics. */
export function toFeaturesPayload(tier: PhotoToCadTier) {
  return { photoToCad: { tier } };
}

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  res
    .status(200)
    .json(toFeaturesPayload(resolvePhotoToCadTier(process.env[PHOTO_TO_CAD_TIER_ENV])));
}
