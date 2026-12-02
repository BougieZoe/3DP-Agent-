/**
 * Client-side presence-tier resolver tests.
 *
 * The client is a thin consumer of a server-decided ceiling, so tests focus on
 * three things that can go wrong at the boundary:
 *   - an unrecognised server tier must not be accepted
 *   - lab requires explicit local opt-in to become visible
 *   - non-200 responses are treated as unavailable rather than crashing
 */
import { describe, it, expect, afterEach } from "vitest";
import { computeEffectiveTier, resolveEffectiveTier, setLabOptIn } from "../features";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("resolveEffectiveTier", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    // Clean up any opt-in left behind by previous runs.
    setLabOptIn(false);
  });

  it("returns off when the server says off", async () => {
    globalThis.fetch = () => Promise.resolve(jsonResponse({ photoToCad: { tier: "off" } })) as typeof fetch;
    expect(await resolveEffectiveTier()).toBe("off");
  });

  it("returns copilot when the server says copilot", async () => {
    globalThis.fetch = () => Promise.resolve(jsonResponse({ photoToCad: { tier: "copilot" } })) as typeof fetch;
    expect(await resolveEffectiveTier()).toBe("copilot");
  });

  it("returns undefined on network failure", async () => {
    globalThis.fetch = () => Promise.reject(new TypeError("network"));
    expect(await resolveEffectiveTier()).toBeUndefined();
  });

  it("treats non-200 as unavailable", async () => {
    globalThis.fetch = () => Promise.resolve(new Response("", { status: 502 }));
    expect(await resolveEffectiveTier()).toBeUndefined();
  });

  it("rejects an unrecognised server tier", async () => {
    globalThis.fetch = () => Promise.resolve(jsonResponse({ photoToCad: { tier: "beta" } })) as typeof fetch;
    expect(await resolveEffectiveTier()).toBeUndefined();
  });

  it.each(["lab", "off", "copilot"])(
    "accepts recognised tiers verbatim when no opt-in needed (%s)",
    async (tier) => {
      if (tier === "lab") return; // handled separately below
      globalThis.fetch = () => Promise.resolve(jsonResponse({ photoToCad: { tier } })) as typeof fetch;
      expect(await resolveEffectiveTier()).toBe(tier);
    },
  );

  it("keeps lab hidden until the user opts in locally", async () => {
    globalThis.fetch = () => Promise.resolve(jsonResponse({ photoToCad: { tier: "lab" } })) as typeof fetch;
    // Fresh opt-in state -> invisible.
    expect(await resolveEffectiveTier()).toBe("off");

    // Opt-in makes it visible again.
    setLabOptIn(true);
    expect(await resolveEffectiveTier()).toBe("lab");
  });

  it("does not let opt-in override an off server", async () => {
    globalThis.fetch = () => Promise.resolve(jsonResponse({ photoToCad: { tier: "off" } })) as typeof fetch;
    setLabOptIn(true);
    expect(await resolveEffectiveTier()).toBe("off");
  });

  it("does not let opt-in override a copilot server", async () => {
    globalThis.fetch = () => Promise.resolve(jsonResponse({ photoToCad: { tier: "copilot" } })) as typeof fetch;
    setLabOptIn(false);
    expect(await resolveEffectiveTier()).toBe("copilot");
  });
});

/**
 * The downgrade rule is pure, so the full ceiling × opt-in matrix is pinned
 * here — this is the contract the rail and the panel both read.
 */
describe("computeEffectiveTier", () => {
  it("stays unresolved while the ceiling is unknown", () => {
    expect(computeEffectiveTier(undefined, true)).toBeUndefined();
    expect(computeEffectiveTier(undefined, false)).toBeUndefined();
  });

  it("passes off through regardless of opt-in", () => {
    expect(computeEffectiveTier("off", true)).toBe("off");
    expect(computeEffectiveTier("off", false)).toBe("off");
  });

  it("passes copilot through regardless of opt-in", () => {
    expect(computeEffectiveTier("copilot", true)).toBe("copilot");
    expect(computeEffectiveTier("copilot", false)).toBe("copilot");
  });

  it("gates lab behind opt-in only", () => {
    expect(computeEffectiveTier("lab", true)).toBe("lab");
    expect(computeEffectiveTier("lab", false)).toBe("off");
  });
});
