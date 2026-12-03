import { useEffect } from "react";
import type { FocusTimer, User } from "../types";
import { getFocusTimer, getState, logFocus, setFocusTimer, updateTask, useFocusTimer } from "./store";
import { isFixed } from "./scheduler";
import { notify, playChime } from "../utils/chime";

/**
 * Pomodoro engine. Time is wall-clock based (`endAt`), so it stays accurate when
 * the tab is in the background or the user is on another page; a global ticker
 * (useFocusTicker in App) performs the focus → break → focus transitions.
 */

const MIN = 60_000;
export const PRESETS = [15, 25, 45, 60];
export const clampMinutes = (n: number, max: number) => Math.min(max, Math.max(1, Math.round(Number(n) || 1)));

export const remainingMs = (t: FocusTimer, now = Date.now()) => (t.status === "running" && t.endAt ? Math.max(0, t.endAt - now) : t.remainingMs);
export const lengthMs = (t: FocusTimer) => (t.mode === "focus" ? t.focusMin : t.breakMin) * MIN;

export function startTimer() {
  const t = getFocusTimer();
  if (t.status === "running") return;
  setFocusTimer({ ...t, status: "running", endAt: Date.now() + t.remainingMs });
}

export function pauseTimer() {
  const t = getFocusTimer();
  if (t.status !== "running") return;
  setFocusTimer({ ...t, status: "paused", remainingMs: remainingMs(t), endAt: undefined });
}

/** Back to a fresh focus session. */
export function resetTimer() {
  const t = getFocusTimer();
  setFocusTimer({ ...t, mode: "focus", status: "idle", remainingMs: t.focusMin * MIN, endAt: undefined, pausedFocusMs: undefined });
}

export function setDurations(focusMin: number, breakMin: number) {
  const t = getFocusTimer();
  if (t.status === "running") return;
  const next = { ...t, focusMin: clampMinutes(focusMin, 180), breakMin: clampMinutes(breakMin, 60) };
  if (t.status === "idle") next.remainingMs = lengthMs(next);
  setFocusTimer(next);
}

export function setLinkedTask(taskId: string | undefined) {
  setFocusTimer({ ...getFocusTimer(), taskId: taskId || undefined });
}

/** Switch tabs while not running. */
export function switchMode(mode: FocusTimer["mode"]) {
  const t = getFocusTimer();
  if (t.status === "running" || t.mode === mode) return;
  setFocusTimer({ ...t, mode, status: "idle", remainingMs: (mode === "focus" ? t.focusMin : t.breakMin) * MIN, endAt: undefined, pausedFocusMs: undefined });
}

/** Take a break now: the focus countdown is paused and resumes after the break. */
export function startBreakNow() {
  const t = getFocusTimer();
  if (t.mode !== "focus") return;
  const now = Date.now();
  setFocusTimer({ ...t, mode: "break", status: "running", endAt: now + t.breakMin * MIN, remainingMs: t.breakMin * MIN, pausedFocusMs: t.status === "idle" ? undefined : remainingMs(t, now) });
}

/** Called when a Recovery Break starts elsewhere: pause focus so break time isn't counted. */
export function pauseFocusForBreak() {
  const t = getFocusTimer();
  if (t.mode === "focus" && t.status === "running") pauseTimer();
}

/** Completed focus time moves the linked task's progress forward. */
function addProgress(taskId: string | undefined, minutes: number) {
  if (!taskId) return;
  const s = getState();
  const task = s.tasks.find((x) => x.id === taskId && x.ownerId === s.sessionUserId);
  if (!task || isFixed(task) || task.progress >= 100 || !(task.estHours > 0)) return;
  updateTask(task.id, { progress: task.progress + (minutes / 60 / task.estHours) * 100 });
}

/** Run due transitions (possibly several, if the tab slept through them). */
export function tickFocus(now = Date.now()) {
  let t = getFocusTimer();
  let guard = 0;
  while (t.status === "running" && t.endAt && now >= t.endAt && guard++ < 4) {
    const endedAt = t.endAt;
    if (t.mode === "focus") {
      logFocus({ kind: "focus", minutes: t.focusMin, taskId: t.taskId, endedAt: new Date(endedAt).toISOString() });
      addProgress(t.taskId, t.focusMin);
      t = { ...t, mode: "break", status: "running", endAt: endedAt + t.breakMin * MIN, remainingMs: t.breakMin * MIN, pausedFocusMs: undefined };
      if (now - endedAt < MIN) {
        playChime();
        void notify("Focus session complete 🎉", `Time for a ${t.breakMin}-minute break.`, "planova-focus");
      }
    } else {
      logFocus({ kind: "break", minutes: t.breakMin, endedAt: new Date(endedAt).toISOString() });
      const resume = t.pausedFocusMs;
      t = { ...t, mode: "focus", status: resume ? "paused" : "idle", remainingMs: resume ?? t.focusMin * MIN, endAt: undefined, pausedFocusMs: undefined };
      if (now - endedAt < MIN) {
        playChime();
        void notify("Break's over", resume ? "Press Resume when you're ready." : "Start your next focus session when you're ready.", "planova-focus");
      }
    }
  }
  if (guard) setFocusTimer(t);
}

/** Global ticker: keeps transitions happening on every page and after background throttling. */
export function useFocusTicker(user: User | null) {
  const timer = useFocusTimer();
  const running = Boolean(user && user.role !== "Guidance" && timer.status === "running");
  useEffect(() => {
    if (!running) return;
    tickFocus();
    const id = setInterval(() => tickFocus(), 1000);
    const onVisible = () => !document.hidden && tickFocus();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [running]);
}
