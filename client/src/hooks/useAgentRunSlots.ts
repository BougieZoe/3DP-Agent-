import { useMemo, useRef, useState } from 'react';
import type { Language } from '@/lib/i18n';

/**
 * One agent run plus how it was produced.
 * `llm: false` marks a purely deterministic rule-engine run (no vision / no
 * Jev consensus calls). It is what allows a language switch to be answered
 * locally and for free, instead of re-spending tokens or showing prose from the
 * previous language.
 */
export interface AgentRunSlot {
  summary: any;
  llm: boolean;
}

export type DeepStep = { index: number; label: string; raw: string };

/** Stable empty list so `deepSteps` keeps a constant identity between renders. */
export const EMPTY_DEEP_STEPS: DeepStep[] = [];

type SlotMap<T> = Partial<Record<Language, T>>;

export interface UseAgentRunSlotsResult {
  // ── rule-engine / agent summary ────────────────────────────────────────
  agentRunSlots: SlotMap<AgentRunSlot>;
  setAgentRunSlots: React.Dispatch<React.SetStateAction<SlotMap<AgentRunSlot>>>;
  agentRun: any | null;
  hasForeignAgentRun: boolean;
  agentSlotPending: Partial<Record<Language, boolean>>;
  setAgentSlotPending: React.Dispatch<React.SetStateAction<Partial<Record<Language, boolean>>>>;
  agentLoading: boolean;
  setAgentLoading: React.Dispatch<React.SetStateAction<boolean>>;
  // ── deep analysis ──────────────────────────────────────────────────────
  deepAgentRunSlots: SlotMap<any>;
  setDeepAgentRunSlots: React.Dispatch<React.SetStateAction<SlotMap<any>>>;
  deepAgentRun: any | null;
  deepStepsSlots: SlotMap<DeepStep[]>;
  setDeepStepsSlots: React.Dispatch<React.SetStateAction<SlotMap<DeepStep[]>>>;
  deepSteps: DeepStep[];
  hasForeignDeepRun: boolean;
  deepAnalysisLoading: boolean;
  setDeepAnalysisLoading: React.Dispatch<React.SetStateAction<boolean>>;
  deepRunningLang: Language | null;
  setDeepRunningLang: React.Dispatch<React.SetStateAction<Language | null>>;
  deepError: string | null;
  setDeepError: React.Dispatch<React.SetStateAction<string | null>>;
  // ── expert review ──────────────────────────────────────────────────────
  expertReviewSlots: SlotMap<any>;
  setExpertReviewSlots: React.Dispatch<React.SetStateAction<SlotMap<any>>>;
  expertReview: any | null;
  // ── helpers ────────────────────────────────────────────────────────────
  /** Always the current language, for async writers that outlive a switch. */
  languageRef: React.MutableRefObject<Language>;
  /**
   * Starts a rule-engine recompute for the current language and returns its
   * ticket. Only the newest ticket may write into a slot / clear the pending
   * flag — a slower earlier run must not overwrite fresher prose.
   */
  beginRuleRecompute: () => number;
  /** True when a newer recompute has started since `seq` was issued. */
  isStaleRuleRecompute: (seq: number) => boolean;
}

/**
 * Per-language storage for agent output.
 *
 * Every agent result carries prose that belongs to exactly ONE language: the
 * rule engine composes its sentences from the language it was called with, and
 * the LLM paths bake the language into the prompt and keep the raw answer
 * verbatim. A single shared state therefore rendered the generation language
 * forever after a language switch, so results are stored in per-language slots
 * and only the current language's slot is ever read.
 */
export function useAgentRunSlots(language: Language): UseAgentRunSlotsResult {
  const [agentRunSlots, setAgentRunSlots] = useState<SlotMap<AgentRunSlot>>({});
  const [deepAgentRunSlots, setDeepAgentRunSlots] = useState<SlotMap<any>>({});
  const [deepStepsSlots, setDeepStepsSlots] = useState<SlotMap<DeepStep[]>>({});
  const [expertReviewSlots, setExpertReviewSlots] = useState<SlotMap<any>>({});
  const [agentLoading, setAgentLoading] = useState(false);
  const [deepAnalysisLoading, setDeepAnalysisLoading] = useState(false);
  // Which language the in-flight deep run belongs to. The spinner belongs to
  // that language's card only — switching away must not show "running" for a
  // language that has no run.
  const [deepRunningLang, setDeepRunningLang] = useState<Language | null>(null);
  const [deepError, setDeepError] = useState<string | null>(null);
  // Languages whose rule-engine summary is being rebuilt locally after a
  // language switch (deterministic, zero model calls). Suppresses the
  // "no result in this language yet" placeholder flash.
  const [agentSlotPending, setAgentSlotPending] = useState<Partial<Record<Language, boolean>>>({});

  // The language a call was started in can differ from the current one by the
  // time it resolves; async writers compare against this to avoid cross-slot
  // contamination.
  const languageRef = useRef<Language>(language);
  languageRef.current = language;

  const ruleRecomputeSeq = useRef(0);
  const beginRuleRecompute = () => ++ruleRecomputeSeq.current;
  const isStaleRuleRecompute = (seq: number) => seq !== ruleRecomputeSeq.current;

  const agentRunSlot = agentRunSlots[language];
  const agentRun = agentRunSlot?.summary ?? null;
  const deepAgentRun = deepAgentRunSlots[language] ?? null;
  const deepSteps = deepStepsSlots[language] ?? EMPTY_DEEP_STEPS;
  const expertReview = expertReviewSlots[language] ?? null;

  // "We have this result, just not in the language you are reading now." Used
  // to explain an empty slot instead of silently showing nothing (or, worse,
  // the other language's prose).
  const hasForeignAgentRun = useMemo(
    () => (Object.keys(agentRunSlots) as Language[]).some((l) => l !== language && !!agentRunSlots[l]?.summary),
    [agentRunSlots, language],
  );
  const hasForeignDeepRun = useMemo(
    () => (Object.keys(deepAgentRunSlots) as Language[]).some((l) => l !== language && !!deepAgentRunSlots[l]),
    [deepAgentRunSlots, language],
  );

  return {
    agentRunSlots,
    setAgentRunSlots,
    agentRun,
    hasForeignAgentRun,
    agentSlotPending,
    setAgentSlotPending,
    agentLoading,
    setAgentLoading,
    deepAgentRunSlots,
    setDeepAgentRunSlots,
    deepAgentRun,
    deepStepsSlots,
    setDeepStepsSlots,
    deepSteps,
    hasForeignDeepRun,
    deepAnalysisLoading,
    setDeepAnalysisLoading,
    deepRunningLang,
    setDeepRunningLang,
    deepError,
    setDeepError,
    expertReviewSlots,
    setExpertReviewSlots,
    expertReview,
    languageRef,
    beginRuleRecompute,
    isStaleRuleRecompute,
  };
}
