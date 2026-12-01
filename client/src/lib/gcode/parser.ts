// client/src/lib/gcode/parser.ts
//
// Line-preserving G-code parser.
//
// Why line-preserving: every downstream operation (splice, transform) must emit
// a file a printer will still accept. Reconstructing commands from a struct
// loses vendor footers, firmware macros and config comments that some slicers
// rely on. We therefore keep `raw` for every line and only rewrite the specific
// tokens an edit targets.
//
// Layer semantics mirror server/slicerBridge.ts#parseLayers so a file's layer
// count does not differ between the upload path and the G-code tools:
//   - PrusaSlicer 2.9+ / Orca: `;LAYER_CHANGE` then `;Z:<height>`
//   - PrusaSlicer legacy / Bambu: `;LAYER:<n>` then `;Z:<height>`
//   - Files with no markers fall back to rising-Z detection.

import type {
  GcodeFlavor,
  GcodeLayer,
  GcodeLine,
  GcodeMetadata,
  GcodeStats,
  ParsedGcode,
} from './types';

/** Commands that carry motion parameters we care about. */
const MOTION_COMMANDS = new Set(['G0', 'G00', 'G1', 'G01', 'G2', 'G02', 'G3', 'G03']);

/**
 * Parse a numeric token such as `-0.35` or `.35` from a parameter letter.
 * PrusaSlicer omits leading zeros (`Z.35`), so the integer part is optional.
 */
export function numAfter(line: string, letter: string): number | null {
  const m = new RegExp(`(?:^|[\\s*])${letter}(-?\\d*\\.?\\d+(?:[eE][-+]?\\d+)?)`).exec(line);
  return m ? parseFloat(m[1]) : null;
}

/** Extract the command token (`G1`, `M104`, ...) from a line, upper-cased. */
export function commandToken(line: string): string | null {
  const m = /^([GM]\d+(?:\.\d+)?)/i.exec(line.trim());
  return m ? m[1].toUpperCase() : null;
}

/**
 * Parse every numeric parameter of a command line into a letter->value map.
 * The command token itself is stripped first so `G1` does not report `G: 1`.
 */
export function parseParams(line: string): Record<string, number> {
  const body = line.trim().replace(/^[GM]\d+(?:\.\d+)?/i, '');
  const params: Record<string, number> = {};
  const re = /([A-Za-z])(-?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    params[m[1].toUpperCase()] = parseFloat(m[2]);
  }
  return params;
}

/** Strip an end-of-line comment, respecting that `;` may appear inside nothing else. */
function stripComment(line: string): string {
  const i = line.indexOf(';');
  return i >= 0 ? line.slice(0, i) : line;
}

/** Convert `1h 2m 3s` / `27m 25s` / `42s` into minutes. */
function parseTimeString(s: string): number | null {
  let total = 0;
  let matched = false;
  const h = /(\d+)h/.exec(s);
  if (h) {
    total += parseInt(h[1], 10) * 60;
    matched = true;
  }
  const m = /(\d+)m/.exec(s);
  if (m) {
    total += parseInt(m[1], 10);
    matched = true;
  }
  const sec = /(\d+)s/.exec(s);
  if (sec) {
    total += parseInt(sec[1], 10) / 60;
    matched = true;
  }
  return matched ? Math.round(total * 100) / 100 : null;
}

/** Guess which slicer produced the file from its header comments. */
function detectFlavor(lines: GcodeLine[]): GcodeFlavor {
  const head = lines
    .slice(0, 60)
    .map((l) => l.raw)
    .join('\n')
    .toLowerCase();
  if (head.includes('orcaslicer')) return 'orca';
  if (head.includes('bambustudio') || head.includes('bambu lab')) return 'bambu';
  if (head.includes('prusaslicer') || head.includes('prusa')) return 'prusaslicer';
  if (head.includes('cura')) return 'cura';
  return 'unknown';
}

/** Parse a full G-code file into lines, layers, metadata and statistics. */
export function parseGcode(gcode: string): ParsedGcode {
  const rawLines = gcode.split('\n');
  const lines: GcodeLine[] = [];
  const layers: GcodeLayer[] = [];
  const warnings: string[] = [];

  let currentLayer = -1;
  let pendingLayerChange = false;
  let explicitLayerNumber: number | null = null;
  let lastZ: number | null = null;

  // Motion state.
  let x = 0;
  let y = 0;
  let z = 0;
  let e = 0;
  let absoluteExtrusion = true;
  let hasRelativeMoves = false;
  let lastFeedrate = 0;

  // Stats accumulators.
  let extrusionLengthMm = 0;
  let travelLengthMm = 0;
  let filamentUsedMm = 0;
  let moveCount = 0;
  let maxZMm = 0;

  // Metadata accumulators, first hit wins.
  let nozzleTempC: number | null = null;
  let bedTempC: number | null = null;

  const openLayer = (zValue: number): void => {
    if (currentLayer >= 0) {
      layers[currentLayer].endLine = lines.length - 1;
    }
    const heightMm = lastZ !== null ? Math.max(0, Math.round((zValue - lastZ) * 1000) / 1000) : 0;
    layers.push({
      index: layers.length,
      zMm: zValue,
      heightMm,
      startLine: lines.length,
      endLine: lines.length,
    });
    currentLayer = layers.length - 1;
    lastZ = zValue;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();

    if (trimmed.length === 0) {
      lines.push({ index: i, raw, kind: 'blank', layerIndex: currentLayer });
      continue;
    }

    if (trimmed.startsWith(';')) {
      // --- Layer markers -------------------------------------------------
      if (trimmed === ';LAYER_CHANGE' || trimmed.startsWith(';LAYER_CHANGE ')) {
        pendingLayerChange = true;
        lines.push({ index: i, raw, kind: 'comment', layerIndex: currentLayer });
        continue;
      }
      const layerMatch = /^;LAYER:(\d+)/.exec(trimmed);
      if (layerMatch) {
        explicitLayerNumber = parseInt(layerMatch[1], 10);
        pendingLayerChange = true;
        lines.push({ index: i, raw, kind: 'comment', layerIndex: currentLayer });
        continue;
      }
      const zMatch = /^;Z:(-?[\d.]+)/.exec(trimmed);
      if (zMatch) {
        const declaredZ = parseFloat(zMatch[1]);
        // Open a layer when a marker asked for one, or when Z actually moved.
        // A repeated ;Z: with an identical value would double-count layers.
        if (pendingLayerChange || currentLayer < 0 || Math.abs(declaredZ - (lastZ ?? -1)) > 1e-9) {
          openLayer(declaredZ);
          pendingLayerChange = false;
          explicitLayerNumber = null;
        }
        lines.push({ index: i, raw, kind: 'comment', layerIndex: currentLayer });
        continue;
      }

      // --- Metadata comments ---------------------------------------------
      if (nozzleTempC === null) {
        const t = /^;\s*(?:nozzle_temperature|temperature)\s*=\s*([\d.]+)/.exec(trimmed);
        if (t) nozzleTempC = parseFloat(t[1]);
      }
      if (bedTempC === null) {
        const b = /^;\s*(?:bed_temperature|first_layer_bed_temperature|bed_temperature_initial_layer)\s*=\s*([\d.]+)/.exec(trimmed);
        if (b) bedTempC = parseFloat(b[1]);
      }

      lines.push({ index: i, raw, kind: 'comment', layerIndex: currentLayer });
      continue;
    }

    // --- Command lines ----------------------------------------------------
    const code = stripComment(raw).trim();
    const cmd = commandToken(code);
    const params = cmd ? parseParams(code) : {};
    lines.push({ index: i, raw, kind: 'command', cmd: cmd ?? undefined, params, layerIndex: currentLayer });

    if (!cmd) continue;

    switch (cmd) {
      case 'G90':
        hasRelativeMoves = hasRelativeMoves || false;
        break;
      case 'G91':
        hasRelativeMoves = true;
        break;
      case 'M82':
        absoluteExtrusion = true;
        break;
      case 'M83':
        absoluteExtrusion = false;
        break;
      case 'G92': {
        if (params.X !== undefined) x = params.X;
        if (params.Y !== undefined) y = params.Y;
        if (params.Z !== undefined) z = params.Z;
        if (params.E !== undefined) e = params.E;
        break;
      }
      case 'M104':
      case 'M109':
        if (nozzleTempC === null && params.S !== undefined && params.S > 0) nozzleTempC = params.S;
        break;
      case 'M140':
      case 'M190':
        if (bedTempC === null && params.S !== undefined && params.S > 0) bedTempC = params.S;
        break;
      default:
        break;
    }

    if (cmd === 'G28') {
      // Homing resets the machine origin; drop our tracked position.
      x = 0;
      y = 0;
      z = 0;
      continue;
    }

    if (!MOTION_COMMANDS.has(cmd)) continue;
    // G2/G3 are arcs; distance is approximated conservatively below. Relative
    // moves inside a G91 block are tracked so stats stay sane, but the
    // splicer refuses to resume such files.
    const relative = hasRelativeMoves;
    const nextX = params.X !== undefined ? (relative ? x + params.X : params.X) : x;
    const nextY = params.Y !== undefined ? (relative ? y + params.Y : params.Y) : y;
    const nextZ = params.Z !== undefined ? (relative ? z + params.Z : params.Z) : z;
    const nextE = params.E !== undefined ? (relative && !absoluteExtrusion ? e + params.E : params.E) : e;
    const dx = nextX - x;
    const dy = nextY - y;
    const dz = nextZ - z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const deltaE = absoluteExtrusion ? nextE - e : params.E ?? 0;

    if (params.F !== undefined && params.F > 0) lastFeedrate = params.F;

    if (distance > 1e-9) {
      moveCount++;
      if (deltaE > 1e-9) {
        extrusionLengthMm += distance;
        filamentUsedMm += deltaE;
      } else {
        travelLengthMm += distance;
      }
    }

    x = nextX;
    y = nextY;
    z = nextZ;
    e = nextE;
    if (z > maxZMm) maxZMm = z;
  }

  if (currentLayer >= 0) layers[currentLayer].endLine = lines.length - 1;

  // --- Files without markers: fall back to rising-Z detection -------------- //
  if (layers.length === 0) {
    let prevZ = Number.NEGATIVE_INFINITY;
    for (const line of lines) {
      if (line.kind !== 'command' || !line.cmd) continue;
      if (!MOTION_COMMANDS.has(line.cmd)) continue;
      const zParam = line.params?.Z;
      if (zParam === undefined) continue;
      if (zParam > prevZ + 1e-6) {
        const heightMm = prevZ === Number.NEGATIVE_INFINITY ? 0 : Math.round((zParam - prevZ) * 1000) / 1000;
        layers.push({
          index: layers.length,
          zMm: zParam,
          heightMm,
          startLine: line.index,
          endLine: lines.length - 1,
        });
        if (layers.length > 1) layers[layers.length - 2].endLine = line.index - 1;
        prevZ = zParam;
      }
    }
    // Re-stamp layerIndex now that we know the boundaries.
    for (const layer of layers) {
      for (let i = layer.startLine; i <= layer.endLine && i < lines.length; i++) {
        lines[i].layerIndex = layer.index;
      }
    }
    if (layers.length > 0) warnings.push('no slicer layer markers found; layers inferred from Z changes');
  }

  // A file with motion but no Z information at all still has to be addressable:
  // without a synthetic layer the splicer cannot express "resume at the start".
  if (layers.length === 0 && moveCount > 0) {
    layers.push({
      index: 0,
      zMm: 0,
      heightMm: 0,
      startLine: 0,
      endLine: lines.length - 1,
    });
    for (const line of lines) line.layerIndex = 0;
    warnings.push('no layer markers or Z values found; whole file treated as a single layer at z=0');
  }

  // --- Declared metadata ---------------------------------------------------- //
  const text = gcode;
  const layerCountMatch = /^;\s*(?:total layers count|layer_count)\s*=\s*(\d+)/m.exec(text);
  const layerHeightMatch = /^;\s*layer_height\s*=\s*([\d.]+)/m.exec(text);
  const timeMatch = /^;\s*estimated printing time(?:\s*\([^)]*\))?\s*=\s*(.+)$/m.exec(text);
  const gramsMatch = /^;\s*filament used \[g\]\s*=\s*([\d.]+)/m.exec(text);

  const metadata: GcodeMetadata = {
    declaredLayerCount: layerCountMatch ? parseInt(layerCountMatch[1], 10) : 0,
    declaredLayerHeightMm: layerHeightMatch ? parseFloat(layerHeightMatch[1]) : null,
    declaredPrintTimeMinutes: timeMatch ? parseTimeString(timeMatch[1]) : null,
    filamentGrams: gramsMatch ? parseFloat(gramsMatch[1]) : null,
    nozzleTempC,
    bedTempC,
    flavor: detectFlavor(lines),
  };

  const stats: GcodeStats = {
    layerCount: layers.length,
    maxZMm,
    extrusionLengthMm,
    travelLengthMm,
    filamentUsedMm,
    moveCount,
  };

  const parsed: ParsedGcode = { lines, layers, metadata, stats, hasRelativeMoves };
  if (warnings.length > 0) {
    (parsed as ParsedGcode & { parseWarnings?: string[] }).parseWarnings = warnings;
  }
  return parsed;
}

/** Extract the source text for a layer, inclusive of its marker lines. */
export function layerText(parsed: ParsedGcode, layerIndex: number): string | null {
  const layer = parsed.layers[layerIndex];
  if (!layer) return null;
  return parsed.lines
    .slice(layer.startLine, layer.endLine + 1)
    .map((l) => l.raw)
    .join('\n');
}
