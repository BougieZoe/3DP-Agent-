import { describe, it, expect } from 'vitest';
import {
  clampY,
  dockXFor,
  nearestEdge,
  parseDockPosition,
  revealWidth,
  DOCK_MARGIN,
  MIN_REVEAL_PX,
} from '@/hooks/useEdgeDock';

// Geometry of the dock is the part that silently breaks layouts, so it is
// pinned down here: everything below is pure and independent of the DOM.

describe('clampY', () => {
  it('keeps the dock inside the viewport with a margin', () => {
    expect(clampY(-100, 800, 44)).toBe(DOCK_MARGIN);
    expect(clampY(10_000, 800, 44)).toBe(800 - DOCK_MARGIN - 44);
  });

  it('passes through a y that is already in range', () => {
    expect(clampY(420, 800, 44)).toBe(420);
  });

  it('falls back to the top margin when the dock is taller than the viewport', () => {
    expect(clampY(300, 100, 200)).toBe(DOCK_MARGIN);
  });

  it('rejects non-finite input', () => {
    expect(clampY(Number.NaN, 800, 44)).toBe(DOCK_MARGIN);
    expect(clampY(Number.POSITIVE_INFINITY, 800, 44)).toBe(DOCK_MARGIN);
  });
});

describe('revealWidth', () => {
  it('leaves roughly 60% of the dock inside the viewport', () => {
    expect(revealWidth(120)).toBeCloseTo(72);
  });

  it('never leaves a sliver thinner than the 24px click target', () => {
    expect(revealWidth(30)).toBe(MIN_REVEAL_PX);
    expect(revealWidth(0)).toBe(MIN_REVEAL_PX);
    expect(revealWidth(Number.NaN)).toBe(MIN_REVEAL_PX);
  });

  it('never reveals more than the dock itself', () => {
    expect(revealWidth(120)).toBeLessThanOrEqual(120);
  });
});

describe('nearestEdge', () => {
  it('snaps to whichever half holds the dock centre', () => {
    expect(nearestEdge(100, 900)).toBe('left');
    expect(nearestEdge(450, 900)).toBe('right');
    expect(nearestEdge(890, 900)).toBe('right');
  });
});

describe('dockXFor', () => {
  it('parks a right-edge dock with only a sliver showing', () => {
    expect(dockXFor('right', 'edge', 120, 900)).toBe(900 - 72);
  });

  it('mirrors the parked dock on the left edge', () => {
    expect(dockXFor('left', 'edge', 120, 900)).toBe(72 - 120);
  });

  it('places a settled dock one margin away from its edge', () => {
    expect(dockXFor('right', 'docked', 120, 900)).toBe(900 - 120 - DOCK_MARGIN);
    expect(dockXFor('left', 'docked', 120, 900)).toBe(DOCK_MARGIN);
  });

  it('degrades to 0 before the viewport is measured', () => {
    expect(dockXFor('right', 'docked', 120, 0)).toBe(0);
  });
});

describe('parseDockPosition', () => {
  it('reads a stored {edge, y}', () => {
    expect(parseDockPosition('{"edge":"left","y":320}')).toEqual({ edge: 'left', y: 320 });
  });

  it('ignores anything it cannot trust', () => {
    expect(parseDockPosition(null)).toBeNull();
    expect(parseDockPosition('')).toBeNull();
    expect(parseDockPosition('not json')).toBeNull();
    expect(parseDockPosition('{"edge":"top","y":320}')).toBeNull();
    expect(parseDockPosition('{"edge":"left"}')).toBeNull();
    expect(parseDockPosition('{"edge":"left","y":"320"}')).toBeNull();
    expect(parseDockPosition('"left"')).toBeNull();
  });
});
