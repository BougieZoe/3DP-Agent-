/**
 * ChatDock — the single floating entry point of the app.
 *
 * It used to be one of two `fixed` widgets fighting for the bottom-right
 * corner, on top of a separate voice button. Both are gone: voice now lives
 * inside this dock's panel, next to a text field, so nothing can overlap.
 *
 * The dock has three states:
 *   edge     parked half off-screen; a sliver stays clickable
 *   expanded slid fully in and labelled; auto-returns to `edge` when idle
 *   open     the 320px panel (chat composer / photo → CAD)
 *
 * Movement lives in `useEdgeDock`: pointer capture, tap-vs-drag, nearest-edge
 * snap and `{edge, y}` persistence. This component only owns the state machine
 * and the visuals.
 *
 * Uploads still live in the page's own STL drop zone, so the dock deliberately
 * owns no upload surface: it switches its own views instead of nesting cards.
 */
import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { getTranslation, type Language } from '@/lib/i18n';
import type { TranslationKey } from '@/lib/i18n';
import { PhotoToCadPanel } from '@/components/PhotoToCadPanel';
import { useFeatureState } from '@/lib/features';
import { useEdgeDock } from '@/hooks/useEdgeDock';
import type { ActionResult, ExecutionContext } from '@/lib/actionExecutor';

// Voice pulls in ASR backends; keep it out of the initial bundle the same way
// the page used to.
const VoiceControl = lazy(() =>
  import('@/components/VoiceControl').then((m) => ({ default: m.VoiceControl })),
);

type DockView = 'chat' | 'photo';

/** edge → expanded → open, then back to edge. */
type DockMode = 'edge' | 'expanded' | 'open';

/** Idle time before an expanded dock slides back to the edge. */
const AUTO_COLLAPSE_MS = 4000;

/** One layer for the whole dock, so the panel and the trigger cannot separate. */
const DOCK_Z = 'z-40';

declare global {
  interface Window {
    desktopChatFloat?: { open: (origin: string) => Promise<void> | void };
  }
}

interface ChatDockProps {
  language: Language;
  /** Null until a model is loaded — the composer then explains itself. */
  voiceContext?: ExecutionContext | null;
  onVoiceResult?: (result: ActionResult) => void;
}

const tr = (language: Language, key: string, fallback: string): string => {
  const value = getTranslation(language, key as TranslationKey);
  return value && value !== key ? value : fallback;
};

export function ChatDock({ language, voiceContext = null, onVoiceResult }: ChatDockProps) {
  const [mode, setMode] = useState<DockMode>('edge');
  const [floatOpen, setFloatOpen] = useState(false);
  const [view, setView] = useState<DockView>('chat');
  // Bumped by any interaction so the auto-collapse timer restarts.
  const [interactionSeq, setInteractionSeq] = useState(0);

  const dock = useEdgeDock({ atEdge: mode === 'edge' });
  const { edge, dragging, viewport, containerRef, handleProps } = dock;

  const openDetached = useCallback(async () => {
    const bridge = window.desktopChatFloat;
    if (bridge) {
      await bridge.open(window.location.origin);
      setFloatOpen(true);
      return;
    }
    window.open(`${window.location.origin}/?chatFloat=1`, 'chat-float', 'width=440,height=640');
    setFloatOpen(true);
  }, []);

  const chatLabel = tr(language, 'chatAI', 'Chat');
  const photoLabel = tr(language, 'photoToCad', 'Photo → CAD');

  const { serverTier, effectiveTier, optIn, setOptIn } = useFeatureState('photoToCad');
  // The server tier is the ceiling; `lab` additionally needs the local opt-in.
  const photoVisible = effectiveTier === 'lab' || effectiveTier === 'copilot';
  // `lab` advertised but not opted in: offer the opt-in rather than hide silently.
  const labOffered = serverTier === 'lab' && !optIn;

  // If the tier drops while the panel is open (kill switch flipped, or the user
  // turned the lab off), fall back to chat instead of leaving a dead panel up.
  useEffect(() => {
    if (!photoVisible && view === 'photo') setView('chat');
  }, [photoVisible, view]);

  // An expanded dock is a peek, not a destination: fold it away again unless
  // the user keeps interacting with it.
  useEffect(() => {
    if (mode !== 'expanded') return;
    const timer = setTimeout(() => setMode('edge'), AUTO_COLLAPSE_MS);
    return () => clearTimeout(timer);
  }, [mode, interactionSeq]);

  const advance = useCallback(() => {
    setInteractionSeq((n) => n + 1);
    setMode((current) => (current === 'edge' ? 'expanded' : current === 'expanded' ? 'open' : 'edge'));
  }, []);

  const handleTriggerClick = useCallback(() => {
    // A drag (or a long press) ends with a click on the handle; it must not
    // also expand the dock.
    if (dock.consumeClickSuppression()) return;
    advance();
  }, [advance, dock]);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      setInteractionSeq((n) => n + 1);
      // Dragging an open panel would drag 320px of UI around; fold it first so
      // the gesture moves the compact dock only.
      setMode((current) => (current === 'open' ? 'expanded' : current));
      handleProps.onPointerDown(event);
    },
    [handleProps],
  );

  const panelAbove = dock.y > viewport.height / 2;

  return (
    <div
      ref={containerRef}
      data-dock-mode={mode}
      data-dock-edge={edge}
      className={`fixed left-0 top-0 ${DOCK_Z} will-change-transform ${
        dragging ? 'transition-none' : 'transition-transform duration-200 ease-out'
      }`}
      style={{ transform: `translate3d(${dock.x}px, ${dock.y}px, 0)` }}
    >
      {mode === 'open' && (
        <div
          role="dialog"
          aria-label={chatLabel}
          className={`absolute w-80 rounded-xl border border-white/10 bg-neutral-950/95 p-3 text-xs text-neutral-200 shadow-2xl backdrop-blur ${
            panelAbove ? 'bottom-full mb-2' : 'top-full mt-2'
          } ${edge === 'right' ? 'right-0' : 'left-0'}`}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold tracking-wide">{chatLabel.toUpperCase()}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={openDetached}
                disabled={floatOpen}
                className="rounded-sm px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 ring-1 ring-white/10 transition hover:bg-white/5 hover:text-neutral-100 disabled:opacity-40"
                title={tr(language, 'chatDock.floatHint', 'Open in a separate window')}
              >
                {tr(language, 'chatDock.float', 'Float')}
              </button>
              <button
                type="button"
                onClick={() => setMode('edge')}
                className="rounded-sm px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 ring-1 ring-white/10 transition hover:bg-white/5 hover:text-neutral-100"
                title={tr(language, 'chatDock.collapse', 'Collapse')}
                aria-label={tr(language, 'chatDock.collapse', 'Collapse')}
              >
                —
              </button>
            </div>
          </div>

          {/* Icon rail: the camera tab only exists when the tier allows it.
              `off` hides the whole rail so this build looks exactly like the
              pre-photo-CAD version; `lab` without opt-in offers the opt-in only. */}
          {(photoVisible || labOffered) && (
            <div
              role="tablist"
              aria-label={photoLabel}
              className="mb-3 flex items-center gap-1 border-b border-white/10 pb-2"
            >
              {photoVisible ? (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === 'photo'}
                    aria-label={photoLabel}
                    title={view === 'photo' ? `${photoLabel} · ${tr(language, 'chatDock.closePhoto', 'close')}` : photoLabel}
                    onClick={() => setView(view === 'photo' ? 'chat' : 'photo')}
                    className={`flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[11px] font-medium transition-colors ${
                      view === 'photo'
                        ? 'border-primary/50 bg-primary/10 text-primary'
                        : 'border-white/10 text-neutral-400 hover:border-primary/40 hover:text-primary'
                    }`}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
                      <circle cx="12" cy="13" r="3" />
                    </svg>
                    <span>{photoLabel}</span>
                  </button>
                  {effectiveTier === 'lab' && (
                    <button
                      type="button"
                      onClick={() => setOptIn(false)}
                      title={tr(language, 'photoToCadLabEnabled', 'Lab features on · turn off')}
                      className="ml-auto rounded-sm bg-white/5 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-widest text-neutral-400 transition hover:text-neutral-100"
                    >
                      {tr(language, 'photoToCadTierLab', 'Lab')}
                    </button>
                  )}
                  {effectiveTier === 'copilot' && (
                    <span className="ml-auto text-[9px] font-medium text-neutral-500">
                      {tr(language, 'photoToCadTierCopilot', 'Copilot · needs approval')}
                    </span>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setOptIn(true)}
                  className="rounded-sm border border-dashed border-white/15 px-2 py-1 text-[11px] font-medium text-neutral-400 transition hover:border-primary/40 hover:text-primary"
                >
                  {tr(language, 'photoToCadLabEnable', 'Turn on lab features')}
                </button>
              )}
            </div>
          )}

          {view === 'photo' ? (
            <div className="max-h-[60vh] overflow-y-auto pr-0.5">
              <PhotoToCadPanel language={language} embedded />
            </div>
          ) : (
            <Suspense fallback={null}>
              <VoiceControl
                language={language}
                context={voiceContext}
                onResult={onVoiceResult}
              />
            </Suspense>
          )}
        </div>
      )}

      <button
        type="button"
        {...handleProps}
        onPointerDown={handlePointerDown}
        onClick={handleTriggerClick}
        aria-label={chatLabel}
        aria-expanded={mode === 'open'}
        title={`${chatLabel} · ${tr(language, 'chatDock.dragHint', 'Drag to move · click to expand')}`}
        className={`flex select-none items-center gap-2 rounded-full bg-neutral-900/90 px-3 py-2.5 text-xs font-semibold text-white shadow-lg ring-1 ring-white/10 backdrop-blur transition-colors hover:bg-neutral-800 ${
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 21l1.9-4.6A8.4 8.4 0 0 1 4 11.5 8.4 8.4 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5z" />
        </svg>
        {/* Labelled only when docked: the parked sliver stays a compact icon. */}
        <span
          className={`overflow-hidden whitespace-nowrap uppercase transition-all duration-200 ${
            mode === 'edge' ? 'max-w-0 opacity-0' : 'max-w-[6rem] opacity-100'
          }`}
        >
          {chatLabel}
        </span>
      </button>
    </div>
  );
}

export default ChatDock;
