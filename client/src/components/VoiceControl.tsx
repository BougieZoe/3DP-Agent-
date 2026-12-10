/**
 * Voice Control Component
 *
 * Voice + typed command input for the Chat Dock panel.
 *
 * This used to be a free-floating widget with its own `fixed` anchor in the
 * bottom-right corner, which is exactly what collided with the chat launcher.
 * It is now an in-panel composer: voice is one of two ways to issue a command,
 * sitting next to the text field rather than on top of another button.
 *
 * Kept as-is: microphone lifecycle, listening state, transcripts, intent
 * confirmation cards, result cards and command history.
 *
 * `context` is nullable on purpose — the dock is mounted before any model is
 * loaded. In that state the composer stays visible (the panel must not vanish)
 * but both inputs are disabled and explain why.
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import { createBestVoiceController, type VoiceController } from '@/lib/voiceInput';
import { parseIntent, getSuggestedCommands, type UserIntent } from '@/lib/intentParser';
import { getTranslation, type Language } from '@/lib/i18n';
import { executeIntent, type ExecutionContext, type ActionResult } from '@/lib/actionExecutor';

interface VoiceControlProps {
  language?: string;
  /** Null until a model is loaded; disables the composer with an explanation. */
  context?: ExecutionContext | null;
  onResult?: (result: ActionResult) => void;
}

export function VoiceControl({
  language = 'en',
  context = null,
  onResult,
}: VoiceControlProps) {
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [currentIntent, setCurrentIntent] = useState<UserIntent | null>(null);
  const [lastResult, setLastResult] = useState<ActionResult | null>(null);
  const [history, setHistory] = useState<Array<{ intent: UserIntent; result: ActionResult }>>([]);
  const [draft, setDraft] = useState('');
  const voiceRef = useRef<VoiceController | null>(null);

  const lang = language as Language;
  const unavailable = !context;
  const unavailableReason = getTranslation(lang, 'chatDock.voiceUnavailable');
  const suggestions = getSupportedCommands(language);

  // Turn free text (typed or transcribed) into a confirmable intent.
  const handleCommand = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const intent = await parseIntent(trimmed);
    setCurrentIntent(intent);
  }, []);

  // Start listening
  const startListening = useCallback(async () => {
    if (!context) return;
    try {
      const controller = await createBestVoiceController({ language });
      await controller.start();
      voiceRef.current = controller;
      setIsListening(true);

      controller.onResult((text, isFinal) => {
        if (isFinal) {
          setTranscript(text);
          setInterimTranscript('');
          handleCommand(text);
        } else {
          setInterimTranscript(text);
        }
      });

      controller.onError((error) => {
        console.error('Voice error:', error);
        setIsListening(false);
      });
    } catch (err) {
      console.error('Failed to start voice:', err);
    }
  }, [context, language, handleCommand]);

  // Stop listening
  const stopListening = useCallback(() => {
    voiceRef.current?.stop();
    voiceRef.current = null;
    setIsListening(false);
    setInterimTranscript('');
  }, []);

  // Confirm and execute intent
  const confirmIntent = useCallback(async () => {
    if (!currentIntent || !context) return;

    const result = await executeIntent(currentIntent, context);
    setLastResult(result);
    setHistory(prev => [...prev.slice(-9), { intent: currentIntent, result }]);
    setCurrentIntent(null);
    setTranscript('');
    onResult?.(result);
  }, [currentIntent, context, onResult]);

  // Cancel intent
  const cancelIntent = useCallback(() => {
    setCurrentIntent(null);
    setTranscript('');
  }, []);

  // Cleanup
  useEffect(() => {
    return () => {
      voiceRef.current?.stop();
    };
  }, []);

  const submitDraft = () => {
    const text = draft.trim();
    if (!text || unavailable) return;
    setDraft('');
    setTranscript(text);
    void handleCommand(text);
  };

  const composerTitle = unavailable
    ? unavailableReason
    : isListening
      ? getTranslation(lang, 'voiceStopListening')
      : getTranslation(lang, 'voiceStartCommand');

  return (
    <div className="relative flex flex-col gap-2">
      {/* Waveform + live transcript */}
      {isListening && (
        <div className="bg-background/95 border border-border/40 rounded-lg p-2.5 shadow-sm">
          <div className="flex items-center gap-2 mb-1.5">
            <div className="flex gap-0.5" aria-hidden="true">
              {[...Array(5)].map((_, i) => (
                <div
                  key={i}
                  className="w-1 bg-cyan-400 rounded-full animate-pulse"
                  style={{
                    height: `${8 + Math.random() * 16}px`,
                    animationDelay: `${i * 0.1}s`,
                  }}
                />
              ))}
            </div>
            <span className="text-[11px] text-muted-foreground">Listening...</span>
          </div>

          {interimTranscript && (
            <p className="text-xs text-muted-foreground italic mb-1">{interimTranscript}</p>
          )}

          {transcript && !currentIntent && (
            <p className="text-xs text-foreground mb-1">"{transcript}"</p>
          )}
        </div>
      )}

      {/* Intent Confirmation Card */}
      {currentIntent && (
        <div className="bg-background/95 border border-border/40 rounded-lg p-3 shadow-sm">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-mono font-semibold capitalize">
              {currentIntent.action}
            </span>
            <span className={`text-[10px] px-1.5 py-0.5 rounded ${
              currentIntent.confidence >= 0.7
                ? 'bg-green-500/20 text-green-400'
                : 'bg-amber-500/20 text-amber-400'
            }`}>
              {Math.round(currentIntent.confidence * 100)}% confident
            </span>
          </div>

          <p className="text-xs text-muted-foreground mb-2">"{currentIntent.raw}"</p>

          {Object.keys(currentIntent.params ?? {}).length > 0 && (
            <pre className="text-[10px] bg-muted/50 rounded p-2 mb-2 overflow-x-auto">
              {JSON.stringify(currentIntent.params, null, 2)}
            </pre>
          )}

          <div className="flex gap-2">
            <button
              onClick={confirmIntent}
              className="flex-1 px-2.5 py-1.5 text-[11px] rounded bg-cyan-500/20 text-cyan-400 border border-cyan-500/40 hover:bg-cyan-500/30 transition-colors"
            >
              Execute
            </button>
            <button
              onClick={cancelIntent}
              className="flex-1 px-2.5 py-1.5 text-[11px] rounded bg-muted text-muted-foreground border border-border hover:bg-muted/80 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Last result */}
      {lastResult && !currentIntent && (
        <div
          className={`rounded-lg p-2.5 border text-xs ${
            lastResult.success
              ? 'bg-green-500/10 border-green-500/40 text-green-400'
              : 'bg-red-500/10 border-red-500/40 text-red-400'
          }`}
        >
          <div className="flex items-center gap-1.5 mb-1">
            <span>{lastResult.success ? '✓' : '✕'}</span>
            <span className="font-semibold capitalize">{lastResult.action}</span>
          </div>
          <p className="text-[11px] opacity-90">{lastResult.message}</p>
        </div>
      )}

      {/* Composer: text field and microphone are two inputs for one action */}
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submitDraft();
            }
          }}
          disabled={unavailable}
          placeholder={getTranslation(lang, 'chatDock.askPlaceholder')}
          aria-label={getTranslation(lang, 'chatDock.askPlaceholder')}
          className="flex-1 min-w-0 bg-background border border-border rounded-full px-3 py-2 text-xs font-mono text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-primary/50 disabled:opacity-50"
        />
        <button
          type="button"
          onClick={isListening ? stopListening : startListening}
          disabled={unavailable}
          aria-label={composerTitle}
          title={composerTitle}
          className={`w-9 h-9 shrink-0 rounded-full flex items-center justify-center transition-colors shadow-sm disabled:opacity-40 disabled:cursor-not-allowed ${
            isListening
              ? 'bg-red-500/20 border-2 border-red-500 text-red-400 animate-pulse'
              : 'bg-cyan-500/20 border-2 border-cyan-500 text-cyan-400 hover:bg-cyan-500/30'
          }`}
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"
            />
          </svg>
        </button>
      </div>

      {unavailable && (
        <p className="text-[10px] text-muted-foreground/80 leading-snug">{unavailableReason}</p>
      )}

      {/* Suggested commands — the panel is narrow, so expose them inline
          instead of the old hover-only overlay. */}
      {!unavailable && !currentIntent && suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {suggestions.slice(0, 3).map((command) => (
            <button
              key={command}
              type="button"
              onClick={() => {
                setDraft(command);
                setTranscript(command);
                void handleCommand(command);
              }}
              className="text-[10px] font-mono px-1.5 py-1 border border-border/50 rounded-sm text-muted-foreground hover:text-primary hover:border-primary/30 transition-colors"
            >
              {command}
            </button>
          ))}
        </div>
      )}

      {history.length > 0 && !currentIntent && !lastResult && (
        <p className="text-[10px] text-muted-foreground/60">
          {history.length} command{history.length === 1 ? '' : 's'} run
        </p>
      )}
    </div>
  );
}

function getSupportedCommands(language: string): string[] {
  return getSuggestedCommands(language);
}
