// client/src/lib/gcode/transform.ts
//
// G-code coordinate transform: shrink compensation, scale, translate, Z shift.
//
// Why a transform instead of re-slicing: measured polymer shrinkage (PLA ~0.3%,
// ABS ~0.5-0.8%, PA-CF often 0.3-1.0%) means a part sliced at nominal size comes
// out undersized in X/Y. The two real-world uses are opposite directions of the
// same maths, so both are exposed explicitly rather than one ambiguous `scale`:
//
//   - compensate: print BIGGER so the cooled part lands on nominal size.
//                 factor = 1 / (1 - s)
//   - matchShrunk: print SMALLER so fresh layers land on an already-shrunk
//                 structure (splicing onto an existing part).
//                 factor = (1 - s)
//
// Editing rules:
// - Only the numeric token of a coordinate parameter is rewritten. Comments,
//   firmware codes and untouched parameters keep their original bytes.
// - Arcs (G2/G3) carry R / I / J, which are lengths and must scale with XY. We
//   scale I/J and R's magnitude; direction (sign of R) is preserved because it
//   encodes which side of the chord the arc bulges toward.
// - Scaling happens around a origin. When the caller does not supply one we use
//   the XY centre of the model's extruded moves so a scaled part stays put
//   instead of drifting toward the bed origin.

import { parseGcode } from './parser';
import type { GcodeTransformOptions, GcodeTransformResult, ParsedGcode } from './types';

const MOTION = new Set(['G0', 'G00', 'G1', 'G01', 'G2', 'G02', 'G3', 'G03']);

/** Rewrite the numeric value of a parameter token, preserving separators. */
function rewriteParam(line: string, letter: string, value: number, decimals = 3): string | null {
  const re = new RegExp(`(^|[\\s*])(${letter})(-?\\d*\\.?\\d+(?:[eE][-+]?\\d+)?)`);
  const m = re.exec(line);
  if (!m) return null;
  const formatted = value.toFixed(decimals).replace(/\.?0+$/, '');
  return line.slice(0, m.index) + m[1] + m[2] + formatted + line.slice(m.index + m[0].length);
}

/** XY centre of every extruding move, used as the default scale origin. */
export function modelCenter(parsed: ParsedGcode): { x: number; y: number } | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let x = 0;
  let y = 0;
  let e = 0;
  for (const line of parsed.lines) {
    if (line.kind !== 'command' || !line.cmd || !MOTION.has(line.cmd)) continue;
    const p = line.params ?? {};
    const nx = p.X ?? x;
    const ny = p.Y ?? y;
    const extruding = p.E !== undefined && p.E > e + 1e-9;
    if (extruding) {
      minX = Math.min(minX, x, nx);
      maxX = Math.max(maxX, x, nx);
      minY = Math.min(minY, y, ny);
      maxY = Math.max(maxY, y, ny);
    }
    x = nx;
    y = ny;
    if (p.E !== undefined) e = p.E;
  }
  if (!Number.isFinite(minX)) return null;
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/**
 * Apply an XY scale / translate / Z offset to a parsed file.
 * Returns the rewritten text plus how many lines actually moved.
 */
export function transformParsed(
  parsed: ParsedGcode,
  options: GcodeTransformOptions,
): GcodeTransformResult {
  const center = modelCenter(parsed);
  const originX = options.originX ?? center?.x ?? 0;
  const originY = options.originY ?? center?.y ?? 0;
  const { scaleX, scaleY } = options;
  const zOffset = options.zOffsetMm ?? 0;
  const dx = options.translateXMm ?? 0;
  const dy = options.translateYMm ?? 0;

  const warnings: string[] = [];
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) {
    throw new Error('scaleX/scaleY must be finite and greater than zero');
  }
  if (Math.abs(scaleX - scaleY) > 1e-9) {
    warnings.push('non-uniform XY scale: circles become ellipses and the part is no longer geometrically similar');
  }
  if (scaleX !== 1 || scaleY !== 1) {
    warnings.push(`nozzle path width is not scaled; a ${((Math.max(scaleX, scaleY) - 1) * 100).toFixed(2)}% change leaves walls slightly over/under-extruded`);
  }

  const out: string[] = [];
  let changedLines = 0;

  for (const line of parsed.lines) {
    if (line.kind !== 'command' || !line.cmd || !MOTION.has(line.cmd)) {
      // G92 can carry coordinates too; scale it so absolute resets stay consistent.
      if (line.kind === 'command' && line.cmd === 'G92' && line.params) {
        let rewritten = line.raw;
        if (line.params.X !== undefined) {
          rewritten = rewriteParam(rewritten, 'X', originX + (line.params.X - originX) * scaleX + dx) ?? rewritten;
        }
        if (line.params.Y !== undefined) {
          rewritten = rewriteParam(rewritten, 'Y', originY + (line.params.Y - originY) * scaleY + dy) ?? rewritten;
        }
        if (line.params.Z !== undefined && zOffset !== 0) {
          rewritten = rewriteParam(rewritten, 'Z', line.params.Z + zOffset) ?? rewritten;
        }
        if (rewritten !== line.raw) changedLines++;
        out.push(rewritten);
        continue;
      }
      out.push(line.raw);
      continue;
    }

    const p = line.params ?? {};
    let rewritten = line.raw;
    let touched = false;

    if (p.X !== undefined) {
      const next = rewriteParam(rewritten, 'X', originX + (p.X - originX) * scaleX + dx);
      if (next !== null) { rewritten = next; touched = true; }
    }
    if (p.Y !== undefined) {
      const next = rewriteParam(rewritten, 'Y', originY + (p.Y - originY) * scaleY + dy);
      if (next !== null) { rewritten = next; touched = true; }
    }
    if (p.Z !== undefined && zOffset !== 0) {
      const next = rewriteParam(rewritten, 'Z', p.Z + zOffset);
      if (next !== null) { rewritten = next; touched = true; }
    }

    // Arc geometry: I/J are centre offsets from the current point, R is a radius.
    if (line.cmd === 'G2' || line.cmd === 'G02' || line.cmd === 'G3' || line.cmd === 'G03') {
      if (p.I !== undefined) {
        const next = rewriteParam(rewritten, 'I', p.I * scaleX);
        if (next !== null) { rewritten = next; touched = true; }
      }
      if (p.J !== undefined) {
        const next = rewriteParam(rewritten, 'J', p.J * scaleY);
        if (next !== null) { rewritten = next; touched = true; }
      }
      if (p.R !== undefined) {
        const sign = p.R < 0 ? -1 : 1;
        const next = rewriteParam(rewritten, 'R', sign * Math.abs(p.R) * Math.sqrt(scaleX * scaleY));
        if (next !== null) { rewritten = next; touched = true; }
      }
    }

    if (touched) changedLines++;
    out.push(rewritten);
  }

  if (parsed.hasRelativeMoves) {
    warnings.push('source uses G91 relative moves; relative deltas were not scaled, only absolute coordinates');
  }

  return {
    gcode: out.join('\n'),
    changedLines,
    originUsed: { x: originX, y: originY },
    warnings,
  };
}

/** Convenience wrapper: parse raw text then transform. */
export function transformGcode(gcode: string, options: GcodeTransformOptions): GcodeTransformResult {
  return transformParsed(parseGcode(gcode), options);
}

/**
 * Scale factor that makes a printed part land on nominal size given a linear
 * shrinkage fraction. `shrinkagePercent` is a percentage, e.g. 0.5 for 0.5%.
 */
export function scaleFactorForCompensation(shrinkagePercent: number): number {
  const s = shrinkagePercent / 100;
  if (!(s >= 0 && s < 1)) throw new Error('shrinkagePercent must be in [0, 100)');
  return 1 / (1 - s);
}

/**
 * Scale a file UP so the cooled part reaches nominal dimensions.
 * This is the one to use when the printer produces an undersized part.
 */
export function compensateShrinkage(
  gcode: string,
  shrinkagePercent: number,
  options: { originX?: number; originY?: number } = {},
): GcodeTransformResult {
  const factor = scaleFactorForCompensation(shrinkagePercent);
  return transformGcode(gcode, {
    scaleX: factor,
    scaleY: factor,
    originX: options.originX,
    originY: options.originY,
  });
}

/**
 * Scale a file DOWN by the already-realised shrinkage, so fresh layers align
 * with an existing (shrunken) part. This is the splice-time use.
 */
export function matchShrunkGeometry(
  gcode: string,
  shrinkagePercent: number,
  options: { originX?: number; originY?: number } = {},
): GcodeTransformResult {
  const s = shrinkagePercent / 100;
  if (!(s >= 0 && s < 1)) throw new Error('shrinkagePercent must be in [0, 100)');
  const factor = 1 - s;
  return transformGcode(gcode, {
    scaleX: factor,
    scaleY: factor,
    originX: options.originX,
    originY: options.originY,
  });
}
