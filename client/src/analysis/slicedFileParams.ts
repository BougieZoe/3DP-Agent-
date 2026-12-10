/**
 * Pure parser for slice-parameter metadata embedded in G-code / 3MF artefacts.
 *
 * Design goals:
 * - Read-only, side-effect-free, deterministic.
 * - No imports from UI / prefs / pipeline layers.
 * - Fails safely: every public entry-point returns `null` on failure so callers
 *   can fall back to defaults without crashing.
 * - Bounded I/O: G-code is read through a head window plus a tail window of
 *   64 KiB each, never in full, so cost does not scale with file size.
 *
 * Units are millimetres everywhere except `infillPercent`, which follows the
 * repo convention of 0–100 % (see shared/domain/printSettings.ts).
 */

import type { SourcedValue } from '@shared/domain/printSettings';

// ─── Public API ────────────────────────────────────────────────────────────────

export interface SlicedFilePrintSettings {
  nozzleDiameterMm?: number;
  lineWidthMm?: number;
  layerHeightMM?: number;
  infillPercent?: number;
  /** 'gcode' | '3mf' */
  source: 'gcode' | '3mf';
  /** Human-readable provenance detail (e.g. dialect, config-part path). */
  sourceDetail: string;
}

/**
 * Parse print parameters out of a real slicing artefact.
 *
 * @param buf     Raw bytes of the artefact (G-code text or 3MF ZIP).
 * @param name    File name used for extension routing.
 * @returns       Normalised parameter set, or `null` when nothing could be parsed.
 */
export function parsePrintSettingsFromFile(
  buf: ArrayBuffer,
  name: string,
): SlicedFilePrintSettings | null {
  try {
    const ext = extFromName(name);
    switch (ext) {
      case '.gcode':
        return parseGcodeHeader(buf);
      case '.3mf':
        return parseThreeMF(buf);
      default:
        return null;
    }
  } catch {
    // Any unexpected runtime error degrades to "no parameters detected".
    return null;
  }
}

/**
 * Convenience wrapper returning a single sourced value ready for downstream
 * consumers that expect {@link SourcedValue}.
 */
export function buildSourcedValue<T>(value: T): SourcedValue<T> {
  return { value, source: 'sliced-file' };
}

// ─── Internal helpers ──────────────────────────────────────────────────────────

const MAX_GCODE_HEADER_BYTES = 64 * 1024; // 64 KiB
/**
 * Cura 5.x moves most parameters out of the readable header into a single
 * `;SETTING_3 {json}` line that the engine appends at the *end* of the file,
 * after megabytes of toolpath. A head-only read therefore sees Cura files as
 * parameterless. The tail window is a bounded, independent read: it never grows
 * with file size, so a 2 GB G-code costs the same as a small one.
 */
const MAX_GCODE_TAIL_BYTES = 64 * 1024; // 64 KiB

function extFromName(name: string): string {
  if (typeof name !== 'string') return '';
  const idx = name.lastIndexOf('.');
  return idx === -1 ? '' : ('.' + name.slice(idx + 1)).toLowerCase();
}

function bytesOf(buf: ArrayBuffer): Uint8Array | null {
  if (!buf || typeof buf.byteLength !== 'number' || buf.byteLength === 0) return null;
  return new Uint8Array(buf);
}

// UTF-8 decoder; silently drops invalid sequences (a window may start mid-codepoint).
function decodeRange(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function decodeText(buf: ArrayBuffer): string {
  const bytes = bytesOf(buf);
  if (!bytes) return '';
  return decodeRange(bytes.slice(0, MAX_GCODE_HEADER_BYTES));
}

/**
 * Last {@link MAX_GCODE_TAIL_BYTES} of the file, or `''` when the whole file
 * already fits in the head window (no point decoding the same bytes twice).
 */
function decodeTailText(buf: ArrayBuffer): string {
  const bytes = bytesOf(buf);
  if (!bytes || bytes.byteLength <= MAX_GCODE_HEADER_BYTES) return '';
  return decodeRange(bytes.slice(bytes.byteLength - MAX_GCODE_TAIL_BYTES));
}

type KeyValueMap = Map<string, string>;

/**
 * Extract normalised `key -> raw value` pairs from comment-style metadata.
 *
 * Recognised line shapes (all normalised to the same key space):
 *   ; key = value     (PrusaSlicer / OrcaSlicer)
 *   ; key: value      (older forks)
 *   ;key=value        (BambuStudio compact form)
 *   @name = <label> + value = <number>   (Cura style, handled below)
 *
 * With `allowBare`, also accepts `key = value` lines without a leading `;`,
 * which is how slicer config parts inside a .3mf store their settings.
 */
function extractPairs(text: string, opts?: { allowBare?: boolean }): KeyValueMap {
  const allowBare = opts?.allowBare === true;
  const map: KeyValueMap = new Map();

  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trimStart();
    let body: string;
    if (trimmed.startsWith(';')) {
      body = trimmed.slice(1).trim();
    } else if (allowBare && trimmed.length > 0 && !trimmed.startsWith('[') && !trimmed.startsWith('#')) {
      body = trimmed.trim();
    } else {
      continue;
    }
    if (!body.length) continue;

    // Keys may contain spaces ("Layer height"), dots/dashes; values are free text.
    let m = /^([A-Za-z][A-Za-z0-9_.\- ]*?)\s*[=:]\s*(.+)$/u.exec(body);
    if (!m) {
      m = /^([A-Za-z][A-Za-z0-9_.\- ]*?)=(.+)$/u.exec(body);
    }
    if (m) {
      map.set(m[1].trim().toLowerCase(), m[2].trim());
    }
  }

  // Cura style: consecutive `@name = <label>` + `value = <number>` pairs.
  const curaMap: KeyValueMap = new Map();
  const pendingLines = text.split(/\r?\n/u);
  let pendingName: string | undefined;
  for (const rawLine of pendingLines) {
    const t = rawLine.trimStart().replace(/\r$/u, '');
    const mName = /^@name\s*=\s*(.+)$/u.exec(t);
    if (mName) {
      pendingName = mName[1].trim().toLowerCase();
      continue;
    }
    const mVal = /^value\s*=\s*(.+)$/u.exec(t);
    if (mVal && pendingName !== undefined) {
      curaMap.set(pendingName, mVal[1].trim());
      pendingName = undefined;
    } else if (!t.startsWith('@')) {
      pendingName = undefined;
    }
  }
  for (const [k, v] of curaMap) {
    if (!map.has(k)) map.set(k, v);
  }

  return map;
}

// ─── Cura 5.x tail block: `;SETTING_3 { json }` ────────────────────────────────

/** Marker Cura 5.x writes immediately before its flattened settings JSON. */
const CURA_SETTING_MARKER = ';SETTING_3';

/**
 * Canonical keys looked up in the SETTING_3 JSON, in priority order.
 *
 * Priority is the whole point: Cura emits dozens of keys containing
 * "line width" (`wall_line_width_0`, `skin_line_width`, …). The extrusion width
 * actually used for the first wall is the one that drives the thin-wall rule, so
 * `global.line_width` must win over those, and insertion order is what
 * {@link pick} walks.
 */
const CURA_SETTING_KEYS: ReadonlyArray<{ canonical: string; paths: readonly string[] }> = [
  { canonical: 'nozzle_diameter', paths: ['global.machine_nozzle_size', 'machine_nozzle_size', 'global.nozzle_diameter', 'nozzle_diameter'] },
  { canonical: 'line_width', paths: ['global.line_width', 'line_width'] },
  { canonical: 'layer_height', paths: ['global.layer_height', 'layer_height'] },
  { canonical: 'infill_sparse_density', paths: ['global.infill_sparse_density', 'infill_sparse_density'] },
];

/** Return the `{…}` object starting at `start`, brace-balanced and string-aware. */
function sliceBalancedObject(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null; // truncated window — treat as "not present"
}

/** Flatten nested JSON into dotted `path -> string` pairs (depth-capped, cycle-free). */
function flattenJson(value: unknown, prefix: string, out: KeyValueMap, depth: number): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    out.set(prefix.toLowerCase(), String(value));
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => flattenJson(item, `${prefix}[${index}]`, out, depth + 1));
    return;
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      flattenJson(child, prefix ? `${prefix}.${key}` : key, out, depth + 1);
    }
  }
}

/**
 * Extract parameters from the tail {@link CURA_SETTING_MARKER} block.
 *
 * Returns canonical-key pairs first, then everything else, so a canonical hit is
 * always reached before a looser look-alike. An unparsable or truncated JSON
 * payload degrades to an empty map rather than throwing.
 */
function extractCuraSettingPairs(text: string): KeyValueMap {
  const out: KeyValueMap = new Map();
  const marker = text.indexOf(CURA_SETTING_MARKER);
  if (marker === -1) return out;
  const brace = text.indexOf('{', marker);
  if (brace === -1) return out;

  const json = sliceBalancedObject(text, brace);
  if (!json) return out;

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return out;
  }

  const flat: KeyValueMap = new Map();
  flattenJson(parsed, '', flat, 0);

  for (const { canonical, paths } of CURA_SETTING_KEYS) {
    for (const path of paths) {
      const raw = flat.get(path);
      if (raw !== undefined && raw.trim().length > 0) {
        out.set(canonical, raw);
        break;
      }
    }
  }
  for (const [key, value] of flat) {
    if (!out.has(key)) out.set(key, value);
  }
  return out;
}

function parseNumeric(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/gu, '');
  const m = /^([+-]?\d*\.?\d+)/u.exec(cleaned);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Length-unit heuristic: values ≥ 10 are treated as micrometres (e.g. a 400 µm
 * bead written as "400") and converted to millimetres; values already inside the
 * plausible millimetre band are kept as-is.
 */
function toMillimetres(raw: string): number | null {
  const n = parseNumeric(raw);
  if (n === null) return null;
  if (n >= 10 && n <= 1500) return +(n / 1000).toFixed(4);
  if (n > 0 && n < 10) return n;
  return null;
}

/** Infill normalisation: accepts either 0–1 fractions or 0–100 percentages. */
function toPercent(raw: string): number | null {
  const n = parseNumeric(raw);
  if (n === null) return null;
  if (n > 0 && n <= 1) return +(n * 100).toFixed(1);
  if (n > 1 && n <= 100) return Math.round(n);
  return null;
}

// ─── Key selection ─────────────────────────────────────────────────────────────

// Candidate selectors keyed by recognisable token sets found in real headers.
// Each predicate receives (normalised-key, raw-value-string).
const NOZZLE_PREDICATES: Array<(k: string, v: string) => boolean> = [
  (k) => k === 'nozzle' || k === 'nozzles',
  (k) => k.includes('nozzle') && k.includes('diam'),
  (k) => k.includes('nozzle') && k.includes('bore'),
  // Cura's SETTING_3 names the bore `machine_nozzle_size`, never "diameter".
  (k) => k.includes('nozzle') && k.includes('size'),
  (k) => k === 'extruder_width' || k === 'extruder_width_mm',
];

const LINE_WIDTH_PREDICATES: Array<(k: string, v: string) => boolean> = [
  (k) => k.includes('line') && k.includes('width'),
  (k) => k.includes('extrusion') && k.includes('width'),
  (k) => k === 'width',
];

const LAYER_HEIGHT_PREDICATES: Array<(k: string, v: string) => boolean> = [
  (k) => k.includes('layer') && k.includes('height'),
  (k) => k === 'layer_h',
];

const INFILL_PREDICATES: Array<(k: string, v: string) => boolean> = [
  (k) => k.includes('infill') && (k.includes('percent') || k.includes('pct') || k.includes('density')),
  (k) => k.includes('density') && !k.includes('wall'),
  (k) => k.includes('infill'),
];

/**
 * Pick the first value that both matches a predicate and survives `validate`.
 * Validation matters for real-world headers, where loosely-matching keys such as
 * `infill_pattern = grid` precede the numeric ones.
 */
function pick(
  map: KeyValueMap,
  preds: Array<(k: string, v: string) => boolean>,
  fallbackKeys: readonly string[],
  validate?: (v: string) => boolean,
): string | undefined {
  const ok = (v: string): boolean => (validate ? validate(v) : true);
  for (const p of preds) {
    for (const [k, v] of map) {
      if (p(k, v) && ok(v)) return v;
    }
  }
  for (const fk of fallbackKeys) {
    const v = map.get(fk);
    if (v !== undefined && ok(v)) return v;
  }
  return undefined;
}

/** Map a normalised key-value space onto {@link SlicedFilePrintSettings} fields. */
function buildSettingsFromPairs(pairs: KeyValueMap): Partial<SlicedFilePrintSettings> {
  const result: Partial<SlicedFilePrintSettings> = {};

  const nozzleRaw = pick(pairs, NOZZLE_PREDICATES, ['nozzle_diameter'], (v) => toMillimetres(v) !== null);
  if (nozzleRaw !== undefined) result.nozzleDiameterMm = toMillimetres(nozzleRaw)!;

  const lwRaw = pick(pairs, LINE_WIDTH_PREDICATES, ['line_width', 'width'], (v) => toMillimetres(v) !== null);
  if (lwRaw !== undefined) result.lineWidthMm = toMillimetres(lwRaw)!;

  const lhRaw = pick(pairs, LAYER_HEIGHT_PREDICATES, ['layer_height', 'height'], (v) => toMillimetres(v) !== null);
  if (lhRaw !== undefined) result.layerHeightMM = toMillimetres(lhRaw)!;

  const infRaw = pick(
    pairs,
    INFILL_PREDICATES,
    ['infill_percent', 'infill_pct', 'infill_density', 'density'],
    (v) => toPercent(v) !== null,
  );
  if (infRaw !== undefined) result.infillPercent = toPercent(infRaw)!;

  return result;
}

/** Best-effort dialect tag for `sourceDetail`. */
function detectDialect(text: string): string {
  const head = text.slice(0, 4096).toLowerCase();
  if (head.includes('prusaslicer')) return 'PrusaSlicer';
  if (head.includes('orcaslicer') || head.includes('orca')) return 'OrcaSlicer';
  if (head.includes('bambustudio') || head.includes('bambu')) return 'BambuStudio';
  if (head.includes('cura')) return 'Cura';
  return 'unknown-slicer';
}

// ─── G-code ────────────────────────────────────────────────────────────────────

function parseGcodeHeader(buf: ArrayBuffer): SlicedFilePrintSettings | null {
  const text = decodeText(buf);
  if (!text.length) return null;

  const pairs = extractPairs(text);

  // Head first, tail second: a value the header already states is authoritative
  // (it is what the slicer rendered), the tail only fills what the head left
  // blank. Merging by key identity is enough because both sides normalise into
  // the same key space, and Cura's canonical tails use distinct spellings.
  const tailText = decodeTailText(buf);
  let fromTail = 0;
  // When the file fits entirely inside the head window, the head already *is*
  // the tail — scanning it twice would only re-read the same bytes.
  const settingText = tailText.length ? tailText : text;
  for (const [key, value] of extractCuraSettingPairs(settingText)) {
    if (!pairs.has(key)) {
      pairs.set(key, value);
      fromTail += 1;
    }
  }

  if (!pairs.size) return null;

  const result = buildSettingsFromPairs(pairs);
  if (!Object.keys(result).length) return null;

  const headDialect = detectDialect(text);
  const dialect = headDialect === 'unknown-slicer' && tailText.length ? detectDialect(tailText) : headDialect;
  const tailNote = fromTail > 0 ? `, ${fromTail} from the tail ${CURA_SETTING_MARKER} block` : '';

  return {
    ...result,
    source: 'gcode',
    sourceDetail: `parsed from ${dialect} G-code header (${pairs.size} key-value pairs scanned${tailNote})`,
  };
}

// ─── 3MF ───────────────────────────────────────────────────────────────────────

/**
 * Whether this runtime can open a `.3mf` at all.
 *
 * Slicer projects are ZIP packages and extraction shells out to the system
 * `unzip` through Node builtins, which a browser bundle does not have. The UI
 * asks this *before* blaming the file, so a web build can say "use .gcode"
 * instead of showing the generic "could not read this file".
 */
export function canReadThreeMF(): boolean {
  // Probed exactly like `parseThreeMF` does it: the bundler leaves `require`
  // unbound in a web build (`typeof` on an unbound name is safe) and resolves it
  // to Node's loader on the desktop runtime. Probing `globalThis.require`
  // instead would say "no" under a bundler that wraps each module.
  return typeof require === 'function';
}

function parseThreeMF(buf: ArrayBuffer): SlicedFilePrintSettings | null {
  // Slicer projects are ZIP packages; the config part lives at
  // `Metadata/<SlicerName>_config.config`. Extraction relies on Node builtins
  // (desktop runtime only), so a browser bundle degrades to `null` here.
  if (!canReadThreeMF()) return null;
  let spawnSync: typeof import('node:child_process').spawnSync;
  let fsMod: typeof import('node:fs');
  let osMod: typeof import('node:os');
  let pathMod: typeof import('node:path');
  try {
    spawnSync = require('node:child_process').spawnSync;
    fsMod = require('node:fs');
    osMod = require('node:os');
    pathMod = require('node:path');
  } catch {
    return null;
  }
  if (!buf || typeof buf.byteLength !== 'number' || buf.byteLength === 0) return null;

  const tmpDir = pathMod.join(osMod.tmpdir(), `marvis-slice-parser-${Date.now()}`);
  try {
    fsMod.mkdirSync(tmpDir, { recursive: true });
    const srcPath = pathMod.join(tmpDir, 'input.3mf');
    fsMod.writeFileSync(srcPath, Buffer.from(buf));

    // 1) Detect whether this package is a slicer project at all.
    const listing = spawnSync('unzip', ['-l', '-q', srcPath], { encoding: 'utf-8', timeout: 10_000 });
    if (listing.status !== 0) return null;

    let cfgName: string | undefined;
    for (const rawLine of String(listing.stdout).split(/\r?\n/u)) {
      const candidate = rawLine.split(/[\t ]+/u).pop()?.trim();
      // Match the config part anywhere in the ZIP path, e.g. Metadata/PrusaSlicer_config.config
      if (candidate && /_config\.config$/i.test(candidate)) {
        cfgName = candidate;
        break;
      }
    }
    if (!cfgName) return null; // plain mesh .3mf, not a slice project

    // 2) Read the config part and map it onto the same key space as G-code.
    const extracted = spawnSync('unzip', ['-p', srcPath, cfgName], { encoding: 'utf-8', timeout: 10_000 });
    if (extracted.status !== 0) return null;

    const pairs = extractPairs(String(extracted.stdout), { allowBare: true });
    if (!pairs.size) return null;

    const result = buildSettingsFromPairs(pairs);
    if (!Object.keys(result).length) return null;

    return {
      ...result,
      source: '3mf',
      sourceDetail: `extracted from 3MF config part "${cfgName}"`,
    };
  } catch {
    return null;
  } finally {
    try {
      fsMod.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* best-effort cleanup */
    }
  }
}
