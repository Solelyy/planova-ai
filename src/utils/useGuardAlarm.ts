import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { AlertKind, FocusGuardSession, GuardMode } from "../services/focusGuard";
import { notify, onNotificationClick, playReminderTone, type StopSound } from "./chime";

export const ALARM_TEXT: Record<AlertKind, { title: string; body: string }> = {
  away: { title: "Stepped away?", body: "No rush — your timer is still running. Let me know when you’re back, or pause it." },
  eyes: { title: "Feeling tired?", body: "Your eyes have been closed for a while. A short break might help more than pushing through." },
  phone: { title: "Quick check-in: still on track?", body: "Spotted a phone in frame. If it’s important, go ahead — otherwise, back to it!" },
};

const REPEAT_MS: Record<GuardMode, number> = { normal: 5_000, demo: 3_000 };
export const SAFETY_CAP_MS = 60_000;

export type AlarmResponse = "back" | "ontrack" | "break" | "pause";

export interface ActiveAlarm {
  kind: AlertKind;
  startedAt: number;
  silenced: boolean; // sound stopped (notification clicked) but the card still waits for a choice
}

interface Options {
  sessionRef: MutableRefObject<FocusGuardSession | null>;
  soundOn: boolean;
  volume: number; // 0–1 for the current reminder mode
  mode: GuardMode;
  running: boolean;
  onBreak: () => void;
  onPause: () => void;
}

/**
 * Persistent Focus Guard reminder: one at a time, tone repeated every 5 s (Demo 3 s) with
 * slowly rising volume until acknowledged, the condition clears, or the 60 s safety cap
 * pauses the timer. Others that fire meanwhile wait in a queue.
 */
export default function useGuardAlarm(o: Options) {
  const [active, setActive] = useState<ActiveAlarm | null>(null);
  const [welcome, setWelcome] = useState(false);
  const [pausedNote, setPausedNote] = useState(false);
  const activeRef = useRef<ActiveAlarm | null>(null);
  const queue = useRef<AlertKind[]>([]);
  const interval = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTone = useRef<StopSound | null>(null);
  const repeats = useRef(0);
  const opts = useRef(o);
  opts.current = o;

  const setBoth = (a: ActiveAlarm | null) => { activeRef.current = a; setActive(a); };

  const stopSound = useCallback(() => {
    if (interval.current) clearInterval(interval.current);
    interval.current = null;
    stopTone.current?.();
    stopTone.current = null;
  }, []);

  const ring = (kind: AlertKind) => {
    const { soundOn, volume } = opts.current;
    if (!soundOn || volume <= 0) return; // sound off → card only
    const level = Math.min(1, volume + 0.05 * repeats.current); // starts at the chosen volume, +5% each repeat (max 100%)
    stopTone.current?.();
    stopTone.current = playReminderTone(kind, level, 1);
  };

  const timeout = useCallback(() => {
    const a = activeRef.current;
    stopSound();
    if (!a) return;
    opts.current.sessionRef.current?.acknowledge(a.kind); // quiet period starts now
    queue.current = [];
    setBoth(null);
    opts.current.onPause();
    setPausedNote(true);
  }, [stopSound]);

  const begin = useCallback((kind: AlertKind) => {
    stopSound();
    repeats.current = 0;
    const a: ActiveAlarm = { kind, startedAt: Date.now(), silenced: false };
    setBoth(a);
    setWelcome(false);
    ring(kind);
    interval.current = setInterval(() => {
      const cur = activeRef.current;
      if (!cur) return;
      if (Date.now() - cur.startedAt >= SAFETY_CAP_MS) return timeout();
      if (cur.silenced) return;
      repeats.current += 1;
      ring(cur.kind);
    }, REPEAT_MS[opts.current.mode]);
    if (document.hidden) void notify(ALARM_TEXT[kind].title, `${ALARM_TEXT[kind].body} Tap to open Planova.`, `guard-${kind}`);
  }, [stopSound, timeout]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Show the next queued reminder if its condition is still happening. */
  const next = useCallback(() => {
    while (queue.current.length) {
      const k = queue.current.shift();
      if (opts.current.running && opts.current.sessionRef.current?.isActive(k)) return begin(k);
    }
  }, [begin]);

  /** A new reminder fired. Only one sounds at a time; others wait. */
  const raise = useCallback((kind: AlertKind) => {
    const cur = activeRef.current;
    if (cur) {
      if (cur.kind !== kind && !queue.current.includes(kind)) queue.current.push(kind);
      return;
    }
    begin(kind);
  }, [begin]);

  /** The condition went away by itself (face back, eyes open, phone gone). */
  const clear = useCallback((kind: AlertKind) => {
    queue.current = queue.current.filter((k) => k !== kind);
    if (activeRef.current?.kind !== kind) return;
    stopSound();
    setBoth(null);
    // "Welcome back" only when nothing else is still happening (e.g. not when a phone is still in frame).
    const another = queue.current.some((k) => opts.current.sessionRef.current?.isActive(k));
    if (another) next();
    else { queue.current = []; setWelcome(true); }
  }, [stopSound, next]);

  /** User clicked a button on the card. */
  const respond = useCallback((answer: AlarmResponse) => {
    const a = activeRef.current;
    stopSound();
    if (!a) return;
    opts.current.sessionRef.current?.acknowledge(a.kind); // existing quiet period, from acknowledgement
    setBoth(null);
    if (answer === "break") { queue.current = []; opts.current.onBreak(); return; }
    if (answer === "pause") { queue.current = []; opts.current.onPause(); return; }
    next();
  }, [stopSound, next]);

  /** Drop everything silently (camera stopped, timer paused, page left). */
  const reset = useCallback(() => {
    stopSound();
    queue.current = [];
    setBoth(null);
  }, [stopSound]);

  // Clicking the browser notification focuses the tab and stops the sound; the card stays for a choice.
  useEffect(() => onNotificationClick((tag) => {
    const a = activeRef.current;
    if (!a || !tag?.startsWith("guard")) return;
    stopSound();
    setBoth({ ...a, silenced: true });
  }), [stopSound]);

  // Timer paused/stopped some other way → nothing to remind about.
  useEffect(() => { if (!o.running) reset(); }, [o.running, reset]);

  useEffect(() => {
    if (!welcome) return;
    const t = setTimeout(() => setWelcome(false), 3_000);
    return () => clearTimeout(t);
  }, [welcome]);

  useEffect(() => stopSound, [stopSound]); // never leave a tone playing after unmount

  return { active, raise, clear, respond, reset, welcome, pausedNote, dismissPausedNote: () => setPausedNote(false) };
}
