/**
 * Presence-tier resolution tests.
 *
 * The flag is the only lever that turns Photo-to-CAD off without a redeploy, so
 * the interesting cases are not the happy paths — they are the ones where the
 * operator's intent and the process's behaviour could diverge silently:
 *
 *   - unset must NOT mean "visible and trusted" (`lab` is opt-in client-side)
 *   - a typo'd value must NOT leave the feature in a mode nobody chose (fails
 *     closed to `off`, because a wrong scale looks exactly like a right one)
 *   - the payload must not leak diagnostics into the public contract
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  DEFAULT_PHOTO_TO_CAD_TIER,
  PHOTO_TO_CAD_TIER_ENV,
  PHOTO_TO_CAD_TIERS,
  getFeatureConfig,
  isPhotoToCadTier,
  resetFeatureConfigCache,
  resolveFeatureConfig,
  resolvePhotoToCadTier,
  toFeaturesPayload,
} from "./features";

describe("resolvePhotoToCadTier", () => {
  it("defaults to lab when the env var is unset", () => {
    expect(resolvePhotoToCadTier(undefined)).toEqual({
      tier: "lab",
      source: "default",
      raw: null,
    });
  });

  it("treats empty and whitespace-only values as unset", () => {
    for (const raw of ["", "   ", "\t\n"]) {
      expect(resolvePhotoToCadTier(raw)).toEqual({
        tier: DEFAULT_PHOTO_TO_CAD_TIER,
        source: "default",
        raw: null,
      });
    }
  });

  it.each(PHOTO_TO_CAD_TIERS)("accepts %s", (tier) => {
    expect(resolvePhotoToCadTier(tier)).toEqual({
      tier,
      source: "env",
      raw: tier,
    });
  });

  it("is tolerant of surrounding whitespace and casing", () => {
    expect(resolvePhotoToCadTier("  Copilot \n")).toEqual({
      tier: "copilot",
      source: "env",
      raw: "Copilot",
    });
  });

  it("fails closed to off on an unrecognised value", () => {
    // A typo must not silently fall back to `lab` — that would expose a
    // feature the operator believed they had configured differently.
    expect(resolvePhotoToCadTier("cpilot")).toEqual({
      tier: "off",
      source: "invalid",
      raw: "cpilot",
    });
  });

  it("does not accept near-miss values", () => {
    for (const raw of ["false", "true", "1", "on", "off ", "lab-copilot"]) {
      const result = resolvePhotoToCadTier(raw);
      if (raw.trim().toLowerCase() === "off") {
        expect(result.source).toBe("env");
        expect(result.tier).toBe("off");
      } else {
        expect(result.source).toBe("invalid");
        expect(result.tier).toBe("off");
      }
    }
  });
});

describe("isPhotoToCadTier", () => {
  it("narrows only the three legal tiers", () => {
    expect(isPhotoToCadTier("lab")).toBe(true);
    expect(isPhotoToCadTier("off")).toBe(true);
    expect(isPhotoToCadTier("copilot")).toBe(true);
    expect(isPhotoToCadTier("LAB")).toBe(false);
    expect(isPhotoToCadTier("")).toBe(false);
    expect(isPhotoToCadTier(undefined)).toBe(false);
    expect(isPhotoToCadTier(1)).toBe(false);
  });
});

describe("resolveFeatureConfig", () => {
  it("reads the tier from the given env object", () => {
    expect(resolveFeatureConfig({ [PHOTO_TO_CAD_TIER_ENV]: "copilot" })).toEqual({
      photoToCad: { tier: "copilot", source: "env", raw: "copilot" },
    });
  });

  it("ignores unrelated env keys", () => {
    expect(
      resolveFeatureConfig({ PHOTO_TO_CAD_TIER: "off", PHOTO_TO_CAD_FLAG: "on" }),
    ).toEqual({
      photoToCad: { tier: "off", source: "env", raw: "off" },
    });
  });
});

describe("getFeatureConfig memoisation", () => {
  const original = process.env[PHOTO_TO_CAD_TIER_ENV];

  beforeEach(() => {
    resetFeatureConfigCache();
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env[PHOTO_TO_CAD_TIER_ENV];
    } else {
      process.env[PHOTO_TO_CAD_TIER_ENV] = original;
    }
    resetFeatureConfigCache();
    vi.restoreAllMocks();
  });

  it("parses once and reuses the cached tier", () => {
    process.env[PHOTO_TO_CAD_TIER_ENV] = "off";
    expect(getFeatureConfig().photoToCad.tier).toBe("off");

    // Mutating the env without a restart must not change the served value:
    // the tier is a deploy-time decision, not a hot-reloaded one.
    process.env[PHOTO_TO_CAD_TIER_ENV] = "copilot";
    expect(getFeatureConfig().photoToCad.tier).toBe("off");
    expect(getFeatureConfig()).toBe(getFeatureConfig());

    resetFeatureConfigCache();
    expect(getFeatureConfig().photoToCad.tier).toBe("copilot");
  });
});

describe("toFeaturesPayload", () => {
  it("exposes only the tier — no diagnostics, no raw env value", () => {
    const payload = toFeaturesPayload({
      photoToCad: { tier: "off", source: "invalid", raw: "cpilot" },
    });

    expect(payload).toEqual({ photoToCad: { tier: "off" } });
    expect(JSON.stringify(payload)).not.toContain("cpilot");
    expect(JSON.stringify(payload)).not.toContain("invalid");
  });
});
