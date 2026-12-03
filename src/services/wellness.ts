import { useMemo } from "react";
import type { WellnessCheck } from "../types";
import { computeWorkload } from "./scheduler";
import { useMyChecks, useMyTasks, usePrefs } from "./store";
import useNow from "../utils/useNow";

/**
 * Burnout *support* signals — gentle prompts to pace the week, never a diagnosis
 * or a score. Nothing here is shared with anyone.
 */

export const HIGH_STRESS = 8;
export const LOW_ENERGY = 3;
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

export interface BurnoutSignal {
  active: boolean;
  reasons: string[];
}

export function burnoutSignal(loadStatus: string, loadPct: number, last: WellnessCheck | undefined, now = Date.now()): BurnoutSignal {
  const reasons: string[] = [];
  if (loadStatus === "Overloaded") reasons.push(`Your next 7 days are ${Math.round(loadPct)}% booked.`);
  if (last && now - new Date(last.createdAt).getTime() < RECENT_MS) {
    if (last.stress >= HIGH_STRESS) reasons.push("Your last check-in showed high stress.");
    if (last.energy <= LOW_ENERGY) reasons.push("Your last check-in showed low energy.");
  }
  return { active: reasons.length > 0, reasons };
}

export function useBurnoutSignal(): BurnoutSignal {
  const tasks = useMyTasks();
  const prefs = usePrefs();
  const checks = useMyChecks();
  const now = useNow();
  return useMemo(() => {
    const wl = computeWorkload(tasks, prefs, now);
    return burnoutSignal(wl.status, wl.loadPct, checks[0], now);
  }, [tasks, prefs, checks, now]);
}

/** A supportive, non-diagnostic note for a check-in. */
export function checkNote(c: WellnessCheck) {
  if (c.stress >= HIGH_STRESS && c.energy <= LOW_ENERGY) return "That sounds like a heavy stretch. A short recovery break and a lighter plan for today might help.";
  if (c.stress >= HIGH_STRESS) return "Stress is running high. Consider protecting a break and moving one non-urgent task.";
  if (c.energy <= LOW_ENERGY) return "Energy is low. Shorter focus sessions and an earlier night could help.";
  if (c.sleep <= 3) return "Sleep has been rough. Try keeping tonight's plan light.";
  if (c.workload >= 8) return "Your workload feels heavy. Planova can spread tasks more gently.";
  return "Thanks for checking in. Keep the breaks you've planned — they help.";
}
