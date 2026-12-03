import { useEffect, useRef } from "react";
import type { Plan, Prefs, Task, User } from "../types";
import { notify } from "../utils/chime";
import { fmtClock, isFixed, isOpen, ms } from "./scheduler";
import { toLocalInput, useMyTasks, usePlan, usePrefs } from "./store";

/**
 * Browser reminders while Planova is open (no push server):
 * - 10 minutes before each approved plan session
 * - the morning of each task deadline (at the start of working hours)
 * Each reminder fires once; sent keys are remembered in localStorage.
 */

const SENT_KEY = "planova.remindersSent";
const LEAD_MS = 10 * 60_000;
const TICK_MS = 30_000;

function loadSent(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(SENT_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function saveSent(sent: Record<string, number>) {
  const cutoff = Date.now() - 3 * 86_400_000;
  const pruned = Object.fromEntries(Object.entries(sent).filter(([, t]) => t > cutoff));
  try {
    localStorage.setItem(SENT_KEY, JSON.stringify(pruned));
  } catch {
    // ignore
  }
}

/** Morning reminder time: start of working hours, but no earlier than 7:00 and no later than noon. */
function morningOf(day: Date, workStart: string) {
  const [h, m] = workStart.split(":").map(Number);
  const at = new Date(day);
  const hour = Math.min(12, Math.max(7, h));
  at.setHours(hour, hour === h ? m : 0, 0, 0);
  return at.getTime();
}

export interface Reminder {
  keys: string[];
  title: string;
  body: string;
  tag: string;
}

/** Which reminders are due right now and haven't been sent yet. Pure — no side effects. */
export function pendingReminders(plan: Plan | null, tasks: Task[], prefs: Prefs, now: number, sent: Record<string, number>): Reminder[] {
  const out: Reminder[] = [];
  for (const b of plan?.blocks ?? []) {
    const start = ms(b.start);
    const key = `session:${b.id}:${b.start}`;
    if (b.done || sent[key] || now < start - LEAD_MS || now >= start) continue;
    const mins = Math.max(1, Math.round((start - now) / 60_000));
    out.push({ keys: [key], tag: key, title: `Starting in ${mins} min: ${b.title}`, body: `${fmtClock(start)}–${fmtClock(ms(b.end))}${b.reason ? ` · ${b.reason}` : ""}` });
  }
  const today = toLocalInput(new Date(now)).slice(0, 10);
  if (now >= morningOf(new Date(now), prefs.workStart)) {
    const due = tasks.filter((t) => !isFixed(t) && isOpen(t) && t.deadline.slice(0, 10) === today && ms(t.deadline) > now && !sent[`due:${t.id}:${today}`]);
    if (due.length) {
      out.push({
        keys: due.map((t) => `due:${t.id}:${today}`),
        tag: `due:${today}`,
        title: due.length === 1 ? `Due today: ${due[0].title}` : `${due.length} deadlines today`,
        body: due.map((t) => `${t.title} · ${fmtClock(ms(t.deadline))}`).join("\n"),
      });
    }
  }
  return out;
}

export function useReminders(user: User | null) {
  const prefs = usePrefs();
  const plan = usePlan();
  const tasks = useMyTasks();
  const latest = useRef({ prefs, plan, tasks });
  latest.current = { prefs, plan, tasks };

  const active = Boolean(user && user.role !== "Guidance" && prefs.notifications);

  useEffect(() => {
    if (!active) return;
    let running = false;
    const tick = async () => {
      if (running || !("Notification" in window) || Notification.permission !== "granted") return;
      running = true;
      const { prefs: p, plan: pl, tasks: ts } = latest.current;
      const now = Date.now();
      const sent = loadSent();
      const due = pendingReminders(pl, ts, p, now, sent);
      for (const r of due) {
        await notify(r.title, r.body, r.tag);
        r.keys.forEach((k) => (sent[k] = now));
      }
      if (due.length) saveSent(sent);
      running = false;
    };
    void tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [active]);
}
