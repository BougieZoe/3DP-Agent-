/**
 * Paced progress for repairs.
 *
 * The server bridge repair on a small mesh finishes in under 300 ms, and the
 * local WASM path is faster still. Streaming those stages straight through means
 * the panel exists for a couple of frames: the user never sees "verifying", and
 * cannot tell a fast success from a silent no-op. So the stages are queued and
 * revealed one at a time with a floor of `minDwell` each.
 *
 * This is presentation only — it never delays the repair itself, and the queue
 * always drains to the real list. A shorter incoming list (a new run, or the
 * state being cleared) resets immediately instead of being paced.
 *
 * The queue belongs to the *owner* of the run (Home), not to the panel: the
 * panel is mounted twice — inside the confirm dialog and in the sidebar — and
 * the dialog unmounts mid-run. A panel-owned queue dies with that instance, and
 * the replacement would mount with the whole history already revealed, skipping
 * every remaining stage. Calling the hook once per run and handing the result
 * down keeps both mounts on the same queue.
 */
import { useEffect, useMemo, useState } from 'react';
import type { RepairProgressEvent } from './repairFlow';

/** Floor for how long a newly visible stage stays the newest stage. */
export const REPAIR_STAGE_MIN_DWELL_MS = 400;

export interface RepairProgressPacing {
  /** Stages that may be shown right now, in arrival order. */
  events: RepairProgressEvent[];
  /** True once every arrived event is on screen — the summary gate. */
  caughtUp: boolean;
}

export function useDwellingRepairProgress(
  events: RepairProgressEvent[],
  minDwellMs: number = REPAIR_STAGE_MIN_DWELL_MS,
): RepairProgressPacing {
  const [shownCount, setShownCount] = useState(events.length);

  useEffect(() => {
    if (events.length <= shownCount) {
      // New run or cleared state: catch up in one go, there is nothing to pace.
      if (shownCount !== events.length) setShownCount(events.length);
      return;
    }
    if (shownCount === 0) {
      // First stage of a run: an empty panel reads as "nothing happened", so it
      // appears at once and the dwell floor applies to the stages after it.
      setShownCount(1);
      return;
    }
    const timer = window.setTimeout(() => {
      setShownCount((count) => Math.min(count + 1, events.length));
    }, minDwellMs);
    return () => window.clearTimeout(timer);
  }, [events.length, shownCount, minDwellMs]);

  const revealed = useMemo(() => events.slice(0, shownCount), [events, shownCount]);
  const caughtUp = revealed.length === events.length;
  return useMemo(() => ({ events: revealed, caughtUp }), [revealed, caughtUp]);
}
