import * as THREE from 'three';
import { getManifold } from './manifoldLoader';

/**
 * Auto-thicken (true mesh offset).
 *
 * The app could *detect* thin walls but not fix them: the only WASM path was
 * `applyRepairAsync`, which needs a counterfactual suggestion produced from
 * agent markers — so a fresh upload usually had no way to thicken anything.
 *
 * The in-browser path is a *local* vertex offset, guided by the measured
 * thin-wall samples: only vertices of faces thinner than the target move, each
 * along its own normal by delta. The caller re-analyses the returned geometry,
 * so the before/after is measured rather than assumed.
 *
 * A true solid offset is not available in the browser: manifold 3.5.1 exposes
 * `offset()` on CrossSection (2D) only — `Manifold.offset` is undefined both on
 * the prototype and on instances (verified by executing the wasm in node, see
 * temp/manifold-probe3.mjs). Minkowski-with-a-sphere is the mathematically
 * correct equivalent and costs ~10-23s on a 5k-triangle model (see
 * scripts/verify-offset-feasibility.mjs and the AGENTS.md record), so a real
 * solid offset belongs on the bridge.
 *
 * Honest limits, surfaced to the caller:
 *  - An open shell has no solid to offset; manifold will fail → we say so and
 *    point at repair instead of silently doing nothing.
 *  - Offsetting grows the part by 2·delta overall and rounds sharp edges. That
 *    is what an offset *is*; the delta is capped so a 0.1mm wall cannot turn a
 *    60mm bracket into a 70mm one.
 */

/** Half the missing thickness: each surface moves outward by this much. */
export function thickenDeltaMm(currentMinWallMm: number | null, targetMm = 0.8): number {
  if (currentMinWallMm == null || !Number.isFinite(currentMinWallMm)) {
    throw new Error('No wall-thickness measurement for this model — thicken needs a measured value.');
  }
  const delta = (targetMm - currentMinWallMm) / 2;
  if (delta <= 0.02) {
    throw new Error(`Walls already at or above ${targetMm} mm (measured ${currentMinWallMm.toFixed(2)} mm).`);
  }
  // A 2mm half-offset is already a 4mm growth per side; anything more is a
  // redesign, not a fix.
  return Math.min(delta, 2);
}

/**
 * Keep a thicken only if the headline wall measurement actually improved.
 * A local offset can move vertices the wrong way on an inconsistent mesh —
 * observed: 0.11mm → 0.02mm on an open STL. Committing that would be worse
 * than doing nothing, so the caller discards it and says so.
 */
export function isThickenImprovement(
  beforeMm: number | null,
  afterMm: number | null,
  toleranceMm = 0.01,
): boolean {
  if (beforeMm == null || afterMm == null) return false;
  if (!Number.isFinite(beforeMm) || !Number.isFinite(afterMm)) return false;
  return afterMm > beforeMm + toleranceMm;
}

export interface ThickenResult {
  geometry: THREE.BufferGeometry;
  deltaMm: number;
  note: string;
  /**
   * Which offset actually produced `geometry`. Reported to the progress list
   * so `data-method` carries the real implementation instead of null: the
   * caller cannot infer it from the tier, because both in-browser paths are
   * tier 'wasm'.
   */
  method: 'manifold-offset' | 'normal-fallback';
}

export interface ThinSample {
  position: { x: number; y: number; z: number };
  thickness: number;
}

/**
 * Local vertex offset, guided by measured thin-wall samples.
 *
 * Used because manifold 3.5.1 exposes `offset()` on CrossSection (2D) only —
 * there is no 3D offset in this build, so the previous `man.offset(delta)`
 * path could never run and always fell back. Offsetting only vertices near
 * samples thinner than the target keeps the rest of the part dimensionally
 * intact, which a blanket solid offset would not.
 */
function localOffset(
  geometry: THREE.BufferGeometry,
  samples: ThinSample[],
  targetMm: number,
  delta: number,
): { geometry: THREE.BufferGeometry; movedVertices: number; thinFaces: number } {
  const geo = geometry.clone();
  geo.computeVertexNormals();

  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const index = geo.getIndex();
  const triangles = index ? index.count / 3 : pos.count / 3;
  // `wallThicknessSamples` carries one entry per triangle, in triangle order
  // (see analysis/wallThickness.ts: the loop pushes one sample per face). That
  // ordering — not the sample position — is what identifies a thin face: the
  // sample sits at the *centroid*, which on a 20 mm face is 7-9 mm away from
  // every vertex, so the old radius test (max(0.6, 0.8) mm) selected nothing
  // and the "thicken" returned an unchanged clone.
  const limit = Math.min(samples.length, triangles);
  const moved = new Set<number>();
  let thinFaces = 0;

  for (let t = 0; t < limit; t++) {
    const s = samples[t];
    if (!s || !Number.isFinite(s.thickness) || s.thickness <= 0 || s.thickness >= targetMm) continue;
    thinFaces++;
    for (let c = 0; c < 3; c++) {
      const vi = index ? index.getX(t * 3 + c) : t * 3 + c;
      if (moved.has(vi)) continue;
      moved.add(vi);
      const nx = nor.getX(vi), ny = nor.getY(vi), nz = nor.getZ(vi);
      const len = Math.hypot(nx, ny, nz) || 1;
      pos.setXYZ(
        vi,
        pos.getX(vi) + (nx / len) * delta,
        pos.getY(vi) + (ny / len) * delta,
        pos.getZ(vi) + (nz / len) * delta,
      );
    }
  }

  if (thinFaces === 0) {
    throw new Error('No thin-wall sample locations to offset — nothing to thicken here.');
  }
  // A zero-vertex result is a no-op that must never be reported as a repair:
  // every metric would come back identical and the caller would blame the
  // measurement instead of the offset.
  if (moved.size === 0) {
    throw new Error(
      `Local offset selected ${thinFaces} thin faces but no vertices to move — the mesh and the wall samples disagree.`,
    );
  }

  pos.needsUpdate = true;
  nor.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return { geometry: geo, movedVertices: moved.size, thinFaces };
}

function toManifoldMesh(geo: THREE.BufferGeometry, manifold: any) {
  const pos = geo.getAttribute('position');
  const idx = geo.getIndex();
  if (!pos || !idx) throw new Error('Geometry is not indexed — cannot offset an open triangle soup.');
  const vertProperties = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    vertProperties[i * 3] = pos.getX(i);
    vertProperties[i * 3 + 1] = pos.getY(i);
    vertProperties[i * 3 + 2] = pos.getZ(i);
  }
  const triVerts = idx.array as Uint32Array | Uint16Array;
  return new manifold.Mesh({
    numProp: 3,
    vertProperties,
    triVerts,
    runIndex: new Uint32Array([0, triVerts.length]),
  });
}

export async function autoThicken(
  geometry: THREE.BufferGeometry,
  currentMinWallMm: number | null,
  targetMm = 0.8,
  samples: ThinSample[] = [],
): Promise<ThickenResult> {
  const delta = thickenDeltaMm(currentMinWallMm, targetMm);

  // Prefer a true solid offset when the running manifold build supports one.
  // On manifold 3.5.1 this guard always trips (no 3D offset exists yet); it is
  // kept so an upgrade that ships `Manifold.offset` is picked up automatically.
  try {
    const manifold = await getManifold();
    if (typeof (manifold as any)?.Manifold?.prototype?.offset !== 'function') {
      throw new Error('no-3d-offset');
    }
    const man = new manifold.Manifold(toManifoldMesh(geometry, manifold));
    const offset = man.offset(delta, 'round', 1.5);
    const mesh = offset.getMesh();
    const positions = new Float32Array(mesh.vertProperties);
    const indices = new Uint32Array(mesh.triVerts);
    if (positions.length === 0 || indices.length === 0) throw new Error('empty offset result');
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    out.setIndex(new THREE.BufferAttribute(indices, 1));
    out.computeVertexNormals();
    out.computeBoundingBox();
    return {
      geometry: out,
      deltaMm: delta,
      note: `solid offset +${delta.toFixed(2)}mm per surface`,
      method: 'manifold-offset',
    };
  } catch (err) {
    // Fall through to the measured, local offset. Only a genuinely unusable
    // input (no samples) is an error worth surfacing.
    if (err instanceof Error && err.message === 'No thin-wall sample locations to offset — nothing to thicken here.') {
      throw err;
    }
  }

  const { geometry: local, movedVertices, thinFaces } = localOffset(geometry, samples, targetMm, delta);
  return {
    geometry: local,
    deltaMm: delta,
    note: `local thicken +${delta.toFixed(2)}mm on ${movedVertices.toLocaleString('en-US')} vertices over ${thinFaces.toLocaleString('en-US')} thin faces`,
    method: 'normal-fallback',
  };
}
