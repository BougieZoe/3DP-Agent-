// client/src/lib/gcode/splice.ts
//
// Resume-from-layer splicer.
//
// This is the capability that makes a failed print recoverable: cut the G-code
// at an arbitrary layer and emit a short, self-contained file that brings the
// machine back to the exact state it needs to continue.
//
// Safety contract — read before changing behaviour:
// - We do NOT re-emit the original preamble commands. Vendor preambles often
//   contain a G28 home plus a purge/skirt line; replaying them against a partly
//   printed part risks a crash and always makes a mess. Instead we synthesise a
//   minimal preamble from the file's declared temperatures and the resume Z.
// - We do NOT home the machine. Homing after a partial print gains nothing and
//   can move the gantry through the part. Position is re-established with an
//   explicit G92 relative to the tracked coordinates.
// - Purge happens OUTSIDE the part envelope. Under-extruded restart seams are
//   the usual reason a resumed print fails at the join; priming is not optional.
// - The output only contains what a printer needs to finish the job. It never
//   talks to a device: callers decide whether to upload it.

import { numAfter, parseGcode } from './parser';
import type { ParsedGcode, ResumePoint, SpliceOptions, SpliceResult } from './types';

/** Fallback extruded filament per mm of path for a 0.4 nozzle at 0.2 layers. */
const FALLBACK_E_PER_MM = 0.033;

/** Default travel/travel-feed used inside the generated preamble. */
const PREAMBLE_TRAVEL_FEED = 3000;
const PURGE_FEED = 480;
const DEFAULT_PURGE_MM = 30;
const DEFAULT_CLEARANCE_MM = 10;
const DEFAULT_RETRACT_MM = 2;
/** Vertical lift used while moving to the resume position. */
const SAFE_LIFT_MM = 2;

interface MachineState {
  x: number;
  y: number;
  z: number;
  e: number;
}

/**
 * Replay motion state from the file start up to (not including) `stopLine`.
 * Replaying from the start is deliberate: G92 resets and layer-relative offsets
 * mean a local window is not enough to know where the nozzle really is.
 */
function stateBefore(parsed: ParsedGcode, stopLine: number): MachineState {
  const s: MachineState = { x: 0, y: 0, z: 0, e: 0 };
  let absoluteExtrusion = true;
  let relative = false;

  for (const line of parsed.lines) {
    if (line.index >= stopLine) break;
    if (line.kind !== 'command' || !line.cmd) continue;
    const p = line.params ?? {};
    const code = line.cmd;

    if (code === 'G90') { relative = false; continue; }
    if (code === 'G91') { relative = true; continue; }
    if (code === 'M82') { absoluteExtrusion = true; continue; }
    if (code === 'M83') { absoluteExtrusion = false; continue; }
    if (code === 'G28') { s.x = 0; s.y = 0; s.z = 0; continue; }
    if (code === 'G92') {
      if (p.X !== undefined) s.x = p.X;
      if (p.Y !== undefined) s.y = p.Y;
      if (p.Z !== undefined) s.z = p.Z;
      if (p.E !== undefined) s.e = p.E;
      continue;
    }
    if (code !== 'G0' && code !== 'G00' && code !== 'G1' && code !== 'G01') continue;

    if (p.X !== undefined) s.x = relative ? s.x + p.X : p.X;
    if (p.Y !== undefined) s.y = relative ? s.y + p.Y : p.Y;
    if (p.Z !== undefined) s.z = relative ? s.z + p.Z : p.Z;
    if (p.E !== undefined) s.e = absoluteExtrusion ? p.E : s.e + p.E;
  }
  return s;
}

/** XY envelope of every extruding move inside a layer. */
function layerEnvelope(parsed: ParsedGcode, layerIndex: number): { minX: number; maxX: number; minY: number; maxY: number } | null {
  const layer = parsed.layers[layerIndex];
  if (!layer) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let x = 0;
  let y = 0;
  let e = 0;
  let seen = false;

  for (const line of parsed.lines) {
    if (line.index < layer.startLine) {
      // Keep position tracking in sync up to the layer.
      if (line.kind === 'command' && line.cmd) {
        const p = line.params ?? {};
        if (p.X !== undefined) x = p.X;
        if (p.Y !== undefined) y = p.Y;
        if (p.E !== undefined) e = p.E;
      }
      continue;
    }
    if (line.index > layer.endLine) break;
    if (line.kind !== 'command' || !line.cmd) continue;
    const p = line.params ?? {};
    const px = p.X ?? x;
    const py = p.Y ?? y;
    const extruding = p.E !== undefined && p.E > e + 1e-9;
    if (extruding) {
      minX = Math.min(minX, x, px);
      maxX = Math.max(maxX, x, px);
      minY = Math.min(minY, y, py);
      maxY = Math.max(maxY, y, py);
      seen = true;
    }
    x = px;
    y = py;
    if (p.E !== undefined) e = p.E;
  }

  return seen ? { minX, maxX, minY, maxY } : null;
}

/** Filament mm per path mm measured on the resume layer, for purge sizing. */
function extrusionPerMm(parsed: ParsedGcode, layerIndex: number): number {
  const layer = parsed.layers[layerIndex];
  if (!layer) return FALLBACK_E_PER_MM;
  let path = 0;
  let filament = 0;
  let x = 0;
  let y = 0;
  let e = 0;
  for (const line of parsed.lines) {
    if (line.index < layer.startLine) {
      if (line.kind === 'command' && line.cmd) {
        const p = line.params ?? {};
        if (p.X !== undefined) x = p.X;
        if (p.Y !== undefined) y = p.Y;
        if (p.E !== undefined) e = p.E;
      }
      continue;
    }
    if (line.index > layer.endLine) break;
    if (line.kind !== 'command' || (line.cmd !== 'G1' && line.cmd !== 'G01')) continue;
    const p = line.params ?? {};
    const px = p.X ?? x;
    const py = p.Y ?? y;
    const d = Math.hypot(px - x, py - y);
    if (p.E !== undefined && p.E > e + 1e-9 && d > 1e-9) {
      path += d;
      filament += p.E - e;
    }
    x = px;
    y = py;
    if (p.E !== undefined) e = p.E;
  }
  return path > 1e-6 ? filament / path : FALLBACK_E_PER_MM;
}

/**
 * Build the line range that resumes a print, plus the preamble to get there.
 * Throws when the requested layer is out of range.
 */
export function spliceFromLayer(
  parsed: ParsedGcode,
  point: ResumePoint,
  options: SpliceOptions = {},
): SpliceResult {
  const layer = parsed.layers[point.layerIndex];
  if (!layer) {
    throw new Error(
      `layer ${point.layerIndex} out of range (file has ${parsed.layers.length} layers)`,
    );
  }

  const warnings: string[] = [];
  if (parsed.hasRelativeMoves) {
    warnings.push(
      'source contains G91 relative moves; coordinates were replayed as-is for positioning, verify the resume XY before running',
    );
  }

  const startLine = Math.min(layer.startLine + (point.lineOffset ?? 0), layer.endLine);
  const state = stateBefore(parsed, startLine);
  const resumeZ = layer.zMm;

  // Purge position: outside the part envelope on the +X side. Callers that know
  // their bed bounds should pass an explicit purgeAt.
  const env = layerEnvelope(parsed, point.layerIndex);
  const clearance = options.purgeClearanceMm ?? DEFAULT_CLEARANCE_MM;
  const purgeAt = options.purgeAt ?? {
    x: env ? env.maxX + clearance : clearance,
    y: env ? env.minY : 0,
  };
  if (!options.purgeAt && env) {
    warnings.push(
      `purge point derived from model envelope (x=${purgeAt.x.toFixed(1)}, y=${purgeAt.y.toFixed(1)}); confirm it lies inside the bed`,
    );
  }

  const purgeLength = options.purgeLengthMm ?? DEFAULT_PURGE_MM;
  const retract = options.retractMm ?? DEFAULT_RETRACT_MM;
  const wait = options.waitForTemperature ?? true;
  const ePerMm = extrusionPerMm(parsed, point.layerIndex);
  const purgeE = purgeLength * ePerMm;

  const out: string[] = [];
  out.push('; ==== 3DP-Agent resume splice ====');
  out.push(`; source layers: ${parsed.layers.length}`);
  out.push(`; resume layer: ${point.layerIndex} (z=${resumeZ}mm)`);
  out.push(`; resume point: x=${state.x.toFixed(3)} y=${state.y.toFixed(3)} e=${state.e.toFixed(4)}`);
  out.push(`; purge: ${purgeLength}mm at x=${purgeAt.x.toFixed(2)} y=${purgeAt.y.toFixed(2)}`);
  if (options.note) out.push(`; note: ${options.note}`);
  out.push('; this file is generated, not a slicer output');

  // Carry the original config comments so filament/process context travels with
  // the file. Commands are intentionally dropped (see safety contract above).
  out.push('; ---- original configuration ----');
  for (const line of parsed.lines) {
    if (line.index >= layer.startLine) break;
    if (line.kind === 'comment' && !/^;=====|^;LAYER/i.test(line.raw.trim())) {
      out.push(line.raw.trimEnd());
    }
    if (out.length > 4000) {
      out.push('; (configuration truncated)');
      break;
    }
  }
  out.push('; ---- end configuration ----');

  out.push('G21 ; millimetres');
  out.push('G90 ; absolute positioning');
  out.push('M82 ; absolute extrusion');

  if (parsed.metadata.bedTempC !== null && parsed.metadata.bedTempC > 0) {
    out.push(`M140 S${parsed.metadata.bedTempC} ; bed target`);
    if (wait) out.push(`M190 S${parsed.metadata.bedTempC} ; wait for bed`);
  }
  if (parsed.metadata.nozzleTempC !== null && parsed.metadata.nozzleTempC > 0) {
    out.push(`M104 S${parsed.metadata.nozzleTempC} ; nozzle target`);
    if (wait) out.push(`M109 S${parsed.metadata.nozzleTempC} ; wait for nozzle`);
  }
  if (parsed.metadata.nozzleTempC === null) {
    warnings.push('no nozzle temperature found in source; set it manually before running');
  }

  // Establish coordinates without homing: declare where we already are, lift,
  // travel with the nozzle clear, then descend to the resume Z.
  out.push(`G92 X${state.x.toFixed(3)} Y${state.y.toFixed(3)} Z${resumeZ.toFixed(3)} E${state.e.toFixed(4)}`);
  out.push(`G1 Z${(resumeZ + SAFE_LIFT_MM).toFixed(3)} F${PREAMBLE_TRAVEL_FEED} ; lift`);
  out.push(`G0 X${purgeAt.x.toFixed(3)} Y${purgeAt.y.toFixed(3)} F${PREAMBLE_TRAVEL_FEED} ; move to purge`);
  out.push(`G1 Z${resumeZ.toFixed(3)} F${PREAMBLE_TRAVEL_FEED} ; descend`);

  // Prime: one straight line outside the part until flow is steady.
  out.push('; ---- purge / prime ----');
  out.push('G92 E0');
  out.push(`G1 X${(purgeAt.x + purgeLength).toFixed(3)} Y${purgeAt.y.toFixed(3)} E${purgeE.toFixed(4)} F${PURGE_FEED}`);
  if (retract > 0) out.push(`G1 E${(purgeE - retract).toFixed(4)} F${PREAMBLE_TRAVEL_FEED} ; retract`);
  out.push('; ---- end purge ----');

  // Return to the resume point and resync E so the body continues cleanly.
  out.push(`G0 X${state.x.toFixed(3)} Y${state.y.toFixed(3)} F${PREAMBLE_TRAVEL_FEED}`);
  out.push(`G1 Z${resumeZ.toFixed(3)} F${PREAMBLE_TRAVEL_FEED}`);
  out.push(`G92 E${state.e.toFixed(4)} ; resync extrusion`);
  out.push('; ---- resume body ----');

  const body = parsed.lines
    .slice(startLine, parsed.layers[parsed.layers.length - 1].endLine + 1)
    .map((l) => l.raw);
  out.push(...body);

  return {
    gcode: out.join('\n') + '\n',
    layerIndex: point.layerIndex,
    resumeZMm: resumeZ,
    purgeAt,
    bodyLineCount: body.length,
    warnings,
  };
}

/** Convenience wrapper: parse raw text then splice. */
export function spliceGcode(gcode: string, point: ResumePoint, options?: SpliceOptions): SpliceResult {
  return spliceFromLayer(parseGcode(gcode), point, options);
}

/** Layer index whose Z is closest to a physical height, for UI height input. */
export function layerIndexForZ(parsed: ParsedGcode, zMm: number): number {
  let best = 0;
  let bestDelta = Infinity;
  for (const layer of parsed.layers) {
    const d = Math.abs(layer.zMm - zMm);
    if (d < bestDelta) {
      bestDelta = d;
      best = layer.index;
    }
  }
  return best;
}

/** Re-exported for callers that only need token scanning. */
export { numAfter };
