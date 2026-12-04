import { describe, it, expect } from 'vitest';
import { MESSAGES } from '../catalog';
import { CONTENT, SUPPORTED_LANGUAGES, entryText, translate } from '../content';
import { getTranslation, translations } from '@/lib/i18n';

const keys = Object.keys(MESSAGES);

/**
 * Machine-facing copy (LLM prompt templates) carries `internal: true` and is
 * not part of the translation target — see ContentEntry.internal.
 */
const internalKeys = keys.filter(
  (key) => (MESSAGES[key as keyof typeof MESSAGES] as { internal?: true }).internal === true,
);
const isInternal = (key: string) => internalKeys.includes(key);

/**
 * One catalogue, two views (UI flat map + pipeline translate()). These tests
 * pin the invariants that made the old two-store arrangement unsafe: no
 * missing language, no empty string, and both lookup paths reading the same
 * source.
 */
describe('message catalogue', () => {
  it('has a non-trivial number of messages', () => {
    expect(keys.length).toBeGreaterThan(900);
  });

  it('carries en, ja and zh for every key (baseline languages)', () => {
    const bad: string[] = [];
    for (const [key, entry] of Object.entries(MESSAGES)) {
      for (const lang of ['en', 'ja', 'zh'] as const) {
        const v = (entry as Record<string, string>)[lang];
        if (typeof v !== 'string' || v.trim().length === 0) bad.push(`${key}.${lang}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('never stores an empty string for any supported language', () => {
    // Newer languages (ko/de/es/fr/it/sv) may be missing while translations
    // land, but a present value must never be blank — a blank label is worse
    // than an English fallback because it looks like a rendering bug.
    const bad: string[] = [];
    for (const [key, entry] of Object.entries(MESSAGES)) {
      for (const lang of SUPPORTED_LANGUAGES) {
        const v = (entry as Record<string, string | undefined>)[lang];
        if (v !== undefined && v.trim().length === 0) bad.push(`${key}.${lang}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('falls back to English when a newer language is missing', () => {
    const partial = { en: 'Wall too thin', ja: '壁が薄い', zh: '壁太薄' };
    expect(entryText(partial as never, 'ko')).toBe('Wall too thin');

    // Assert the fallback contract itself, not the current translation state:
    // pick whatever key a language is still missing and require it to read as
    // English. A language that is fully translated simply has nothing to prove.
    for (const lang of ['ko', 'de', 'es', 'fr', 'it', 'sv'] as const) {
      const missing = keys.filter(
        (key) =>
          !isInternal(key) &&
          (MESSAGES[key as keyof typeof MESSAGES] as Record<string, string | undefined>)[
            lang
          ] === undefined,
      );
      for (const key of missing.slice(0, 5)) {
        expect(getTranslation(lang, key)).toBe(translate(CONTENT, key, 'en'));
      }
    }
  });

  it('translates every UI-chrome key in each language that ships chrome', () => {
    // Invariant, not a snapshot: these prefixes are the interface chrome users
    // read to operate the product, so a shipped language must never leave one
    // of them to English fallback. Long-form analysis copy (pdf.*, causality.*,
    // finding.* ...) may still fall back while it is being translated.
    // Promotion path: translate a language's chrome, add it to CHROME_LANGUAGES.
    const CHROME_PREFIXES = [
      'agentDesc.', 'agentName.', 'analysis.', 'bedFit.', 'cad', 'causalChain', 'chat.',
      'clearSelection', 'close', 'configureApiKey', 'consequenceChain', 'critical', 'diag',
      'dim', 'failure', 'featureFree', 'features', 'found', 'generateQuickReport', 'good',
      'history.', 'install', 'layerLabel', 'layerReveal', 'markers', 'mesh', 'metric', 'mfg',
      'minThickness', 'noPatterns', 'noSuggestions', 'notMeasured', 'office', 'overhang',
      'patternsTitle', 'phase', 'photoToCad', 'playback', 'printPath', 'printTime.',
      'regenerate', 'repair', 'report.', 'severity', 'signInToChat', 'suggestions',
      'upload.',
      'switchToChat', 'thermal', 'topology.', 'unit.', 'validation.', 'verdict', 'vision.',
      'volume', 'wallThicknessLabel', 'warning',
    ];
    const CHROME_LANGUAGES = ['en', 'ja', 'zh', 'ko', 'de', 'es', 'fr', 'it', 'sv'] as const;

    // failurePredictor.* is analysis copy, so it is excluded by name: the bare
    // `failure` key shares its prefix but is chrome.
    // Machine-facing entries (internal: true) are prompt templates, not chrome:
    // they are never shown to a person and stay en/ja/zh only.
    const chromeKeys = keys.filter(
      (key) =>
        !isInternal(key) &&
        !key.startsWith('failurePredictor') &&
        CHROME_PREFIXES.some((p) => key.startsWith(p)),
    );
    expect(chromeKeys.length).toBeGreaterThan(300);

    const bad: string[] = [];
    for (const key of chromeKeys) {
      const entry = MESSAGES[key as keyof typeof MESSAGES] as Record<string, string | undefined>;
      for (const lang of CHROME_LANGUAGES) {
        const value = entry[lang];
        if (typeof value !== 'string' || value.trim().length === 0) bad.push(`${key}.${lang}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps machine-facing copy out of the translation target', () => {
    // Invariant, not a snapshot of today's keys: every entry that tells the
    // model what to do must carry the flag, and the flag must never be used on
    // user-visible copy (which would silently exempt it from coverage).
    const MACHINE_PREFIXES = ['prompt.', 'vision.'];
    const unprefixedInternal = internalKeys.filter(
      (key) => !MACHINE_PREFIXES.some((prefix) => key.startsWith(prefix)),
    );
    expect(unprefixedInternal).toEqual([]);

    const promptKeysMissingFlag = keys.filter(
      (key) => key.startsWith('prompt.') && !isInternal(key),
    );
    expect(promptKeysMissingFlag).toEqual([]);

    // A flagged entry still ships real en/ja/zh text — the flag changes the
    // coverage target only, never the lookup contract.
    for (const key of internalKeys) {
      const entry = MESSAGES[key as keyof typeof MESSAGES] as Record<string, string | undefined>;
      for (const lang of ['en', 'ja', 'zh'] as const) {
        expect(typeof entry[lang] === 'string' && entry[lang]!.trim().length > 0).toBe(true);
      }
    }
  });

  it('translates the upload surface in every chrome language', () => {
    // The drop zone is the first screen an upload user sees; it used to hold a
    // private en/ja/zh table, so newer languages opened on English copy.
    const uploadKeys = keys.filter((key) => key.startsWith('upload.'));
    expect(uploadKeys.length).toBeGreaterThanOrEqual(18);
    const bad: string[] = [];
    for (const key of uploadKeys) {
      const entry = MESSAGES[key as keyof typeof MESSAGES] as Record<string, string | undefined>;
      for (const lang of SUPPORTED_LANGUAGES) {
        const value = entry[lang];
        if (typeof value !== 'string' || value.trim().length === 0) bad.push(`${key}.${lang}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('keeps every supported language reachable through the flat UI map', () => {
    for (const lang of SUPPORTED_LANGUAGES) {
      expect(Object.keys(translations[lang])).toHaveLength(keys.length);
    }
  });

  it('exposes the same value through both lookup APIs', () => {
    for (const key of ['pdf.labelQuickCheck', 'causality.chainHeader', 'title', 'verdictReady']) {
      for (const lang of ['en', 'ja', 'zh'] as const) {
        expect(getTranslation(lang, key)).toBe(translate(CONTENT, key, lang));
      }
    }
  });

  it('keeps the flat UI map and the keyed dict in sync', () => {
    expect(Object.keys(translations.en)).toHaveLength(keys.length);
    expect(Object.keys(CONTENT)).toHaveLength(keys.length);
  });

  it('interpolates {param} placeholders through both APIs', () => {
    const templateKey = keys.find((k) => MESSAGES[k as keyof typeof MESSAGES].en.includes('{'));
    expect(templateKey).toBeTruthy();
    const params = { n: 3, count: 3, pct: 3, v: 3, min: 3, faces: 3, threshold: 3, x: 3, y: 3, z: 3, process: 3, message: 3, list: 3 };
    const out = getTranslation('en', templateKey!, params);
    const out2 = translate(CONTENT, templateKey!, 'en', params);
    expect(out).not.toMatch(/\{(n|count|pct|v|min|faces|threshold)\}/);
    expect(out).toBe(out2);
  });
});
