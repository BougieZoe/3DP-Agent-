/**
 * useEdgeDock — movement core for the floating Chat Dock.
 *
 * Why a hook and not a library: the dock needs exactly four behaviours
 * (drag, edge snap, clamp, remember) and none of the ones a full drag library
 * brings (droppables, sensors, drag overlays). `setPointerCapture` is enough,
 * and it keeps touch, pen and mouse on one code path.
 *
 * Two rules are load-bearing:
 *  - A pointer gesture is a *tap* only when it moves < 6px AND ends within
 *    300ms. Anything else is a drag and must never run the tap action, so a
 *    user who drags the dock across the screen does not also expand it.
 *  - Only `{edge, y}` is persisted. Storing `x` would park the dock off-screen
 *    the moment the window gets narrower, so the horizontal position is always
 *    re-derived from the current viewport and the chosen edge.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { readTextPref, writePref } from '@/lib/prefs';

export type DockEdge = 'left' | 'right';

/** `edge` = parked half off-screen; `docked` = fully visible. */
export type DockAnchorMode = 'edge' | 'docked';

export interface DockPosition {
  edge: DockEdge;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface EdgeDockHandleProps {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  style: { touchAction: 'none' };
}

export interface EdgeDock {
  /** Persisted half of the state: the edge it belongs to and its vertical stop. */
  position: DockPosition;
  edge: DockEdge;
  dragging: boolean;
  viewport: ViewportSize;
  /** Resolved screen offset applied as `translate3d(x, y, 0)`. */
  x: number;
  y: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  handleProps: EdgeDockHandleProps;
  /**
   * True once per drag gesture. Call it at the top of the tap handler: a drag
   * ends with a `click` on the handle, and that click must do nothing.
   */
  consumeClickSuppression: () => boolean;
}

/** Preference key; `lib/prefs` adds the shared `3dp.` prefix. */
export const DOCK_POSITION_PREF = 'chatdock.position';

/** Breathing room from the viewport edges, in px. */
export const DOCK_MARGIN = 16;

/** Share of the dock kept on screen while it is parked at an edge. */
export const EDGE_REVEAL_RATIO = 0.6;

/** Smallest tappable width left on screen, so a parked dock stays usable. */
export const MIN_REVEAL_PX = 24;

/** Pointer travel (px) below which a gesture counts as a tap. */
export const TAP_MAX_DISTANCE = 6;

/** Gesture duration (ms) below which a gesture counts as a tap. */
export const TAP_MAX_DURATION = 300;

const readViewport = (): ViewportSize => {
  if (typeof window === 'undefined') return { width: 0, height: 0 };
  return { width: window.innerWidth, height: window.innerHeight };
};

/**
 * Keep the dock fully inside the viewport vertically.
 *
 * A tall dock in a short window can make the lower bound smaller than the
 * upper one; clamping upward first would then park it off-screen, so the range
 * collapses to the top margin instead.
 */
export function clampY(y: number, viewportHeight: number, dockHeight: number): number {
  if (!Number.isFinite(y)) return DOCK_MARGIN;
  const lower = DOCK_MARGIN;
  const upper = Math.max(lower, viewportHeight - DOCK_MARGIN - Math.max(0, dockHeight));
  return Math.min(Math.max(y, lower), upper);
}

/** Width of a `width`-px dock that still shows while parked at an edge. */
export function revealWidth(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return MIN_REVEAL_PX;
  return Math.min(width, Math.max(MIN_REVEAL_PX, width * EDGE_REVEAL_RATIO));
}

/** Closest edge to a dock whose centre sits at `centreX`. */
export function nearestEdge(centreX: number, viewportWidth: number): DockEdge {
  return centreX < viewportWidth / 2 ? 'left' : 'right';
}

/**
 * Screen x for a dock that is parked (`edge`) or fully visible (`docked`).
 *
 * Parked docks hang off their own edge by the hidden share, so the visible
 * sliver stays glued to the screen border instead of floating next to it.
 */
export function dockXFor(
  edge: DockEdge,
  mode: DockAnchorMode,
  width: number,
  viewportWidth: number,
): number {
  if (viewportWidth <= 0) return 0;
  if (mode === 'edge') {
    const reveal = revealWidth(width);
    return edge === 'right' ? viewportWidth - reveal : reveal - Math.max(width, MIN_REVEAL_PX);
  }
  return edge === 'right' ? viewportWidth - width - DOCK_MARGIN : DOCK_MARGIN;
}

/** Parse the stored JSON; anything malformed means "no memory, use defaults". */
export function parseDockPosition(raw: string | null): DockPosition | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const { edge, y } = parsed as { edge?: unknown; y?: unknown };
    if (edge !== 'left' && edge !== 'right') return null;
    if (typeof y !== 'number' || !Number.isFinite(y)) return null;
    return { edge, y };
  } catch {
    return null;
  }
}

function readStoredPosition(): DockPosition | null {
  try {
    return parseDockPosition(readTextPref(DOCK_POSITION_PREF));
  } catch {
    return null;
  }
}

function persistPosition(position: DockPosition): void {
  writePref(
    DOCK_POSITION_PREF,
    JSON.stringify({ edge: position.edge, y: Math.round(position.y) }),
  );
}

interface GestureState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  moved: boolean;
  startedAt: number;
}

export interface UseEdgeDockOptions {
  /** True while the dock is rendered in its half-hidden state. */
  atEdge: boolean;
}

export function useEdgeDock({ atEdge }: UseEdgeDockOptions): EdgeDock {
  const [position, setPosition] = useState<DockPosition>(() => {
    const stored = readStoredPosition();
    if (stored) return stored;
    // No memory yet: sit above the bottom edge of the window, on the right.
    return { edge: 'right', y: readViewport().height - 96 };
  });
  const [viewport, setViewport] = useState<ViewportSize>(readViewport);
  const [size, setSize] = useState<ViewportSize>({ width: 0, height: 0 });
  const [dragging, setDragging] = useState(false);
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<GestureState | null>(null);
  const suppressClickRef = useRef(false);
  // Handlers run outside the render they were created in, so the latest
  // measurements are mirrored into refs instead of becoming stale closures.
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  // Measure the dock itself: its width drives the parked offset and its height
  // bounds the vertical range, and both change between the parked and docked
  // renderings.
  useEffect(() => {
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      setSize((prev) =>
        prev.width === box.width && prev.height === box.height
          ? prev
          : { width: box.width, height: box.height },
      );
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Viewport changes must re-derive the position: a narrower window would
  // otherwise leave a right-parked dock past the new right edge.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewport(readViewport());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  const releaseCapture = useCallback((node: HTMLElement | null, pointerId: number) => {
    try {
      if (node?.hasPointerCapture?.(pointerId)) node.releasePointerCapture(pointerId);
    } catch {
      /* the pointer may already be gone — capture is best-effort */
    }
  }, []);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const node = event.currentTarget;
    // A fresh gesture owns the next click decision, whatever the last one left.
    suppressClickRef.current = false;
    try {
      node.setPointerCapture?.(event.pointerId);
    } catch {
      /* capture unsupported — dragging still works, just not off-element */
    }
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: dockXFor(position.edge, atEdge ? 'edge' : 'docked', sizeRef.current.width, viewportRef.current.width),
      originY: clampY(position.y, viewportRef.current.height, sizeRef.current.height),
      moved: false,
      startedAt: Date.now(),
    };
  }, [atEdge, position.edge, position.y]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) <= TAP_MAX_DISTANCE) return;
      gesture.moved = true;
      setDragging(true);
    }
    const { width, height } = sizeRef.current;
    const view = viewportRef.current;
    // Keep a sliver on screen while dragging: a dock dragged off the edge
    // could not be grabbed again.
    const nextX = Math.min(
      Math.max(gesture.originX + dx, MIN_REVEAL_PX - Math.max(width, MIN_REVEAL_PX)),
      Math.max(0, view.width - MIN_REVEAL_PX),
    );
    const nextY = Math.min(
      Math.max(gesture.originY + dy, 0),
      Math.max(0, view.height - Math.min(height, view.height)),
    );
    setDragPoint({ x: nextX, y: nextY });
  }, []);

  const endGesture = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    releaseCapture(event.currentTarget, gesture.pointerId);

    const elapsed = Date.now() - gesture.startedAt;
    // A drag — or a long press — must not be read as a tap by the click that
    // the browser fires on release.
    suppressClickRef.current = gesture.moved || elapsed >= TAP_MAX_DURATION;

    if (gesture.moved) {
      const { width, height } = sizeRef.current;
      const view = viewportRef.current;
      const fallbackX = dockXFor('right', 'docked', width, view.width);
      const fallbackY = clampY(position.y, view.height, height);
      const finalX = dragPoint?.x ?? fallbackX;
      const finalY = dragPoint?.y ?? fallbackY;
      const next: DockPosition = {
        edge: nearestEdge(finalX + width / 2, view.width),
        y: clampY(finalY, view.height, height),
      };
      setPosition(next);
      persistPosition(next);
    }

    setDragging(false);
    setDragPoint(null);
  }, [dragPoint, position.y, releaseCapture]);

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => endGesture(event),
    [endGesture],
  );
  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => endGesture(event),
    [endGesture],
  );

  const consumeClickSuppression = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  }, []);

  const restingX = dockXFor(position.edge, atEdge ? 'edge' : 'docked', size.width, viewport.width);
  const restingY = clampY(position.y, viewport.height, size.height);

  const handleProps: EdgeDockHandleProps = {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    style: { touchAction: 'none' },
  };

  return {
    position,
    edge: position.edge,
    dragging,
    viewport,
    x: dragPoint ? dragPoint.x : restingX,
    y: dragPoint ? dragPoint.y : restingY,
    containerRef,
    handleProps,
    consumeClickSuppression,
  };
}

export default useEdgeDock;
