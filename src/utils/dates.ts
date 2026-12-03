import type { Tone } from "../components/Badge";

const DAY = 24 * 60 * 60 * 1000;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Whole calendar days from today until the date (negative = past). */
export function daysUntil(iso: string, now = new Date()) {
  return Math.round((startOfDay(new Date(iso)).getTime() - startOfDay(now).getTime()) / DAY);
}

export function dueLabel(iso: string, done = false): { label: string; tone: Tone } {
  if (done) return { label: "Done", tone: "green" };
  const overdue = new Date(iso).getTime() < Date.now();
  const days = daysUntil(iso);
  if (overdue) return { label: "Overdue", tone: "red" };
  if (days === 0) return { label: "Today", tone: "red" };
  if (days === 1) return { label: "Tomorrow", tone: "amber" };
  if (days <= 3) return { label: `${days} days`, tone: "amber" };
  if (days <= 7) return { label: new Date(iso).toLocaleDateString(undefined, { weekday: "short" }), tone: "blue" };
  return { label: new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }), tone: "gray" };
}

export function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** The planner's rolling 7-day window starting today, e.g. "March 17–23". */
export function weekRangeLabel(now = new Date()) {
  const first = startOfDay(now);
  const last = new Date(first);
  last.setDate(first.getDate() + 6);
  const m1 = first.toLocaleDateString(undefined, { month: "long" });
  const m2 = last.toLocaleDateString(undefined, { month: "long" });
  return m1 === m2 ? `${m1} ${first.getDate()}–${last.getDate()}` : `${m1} ${first.getDate()} – ${m2} ${last.getDate()}`;
}

/** Compact clock for timelines, e.g. "8:00", "1:30". */
export function shortClock(t: number) {
  const d = new Date(t);
  return `${d.getHours() % 12 || 12}:${d.getMinutes().toString().padStart(2, "0")}`;
}

export function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? "Magandang umaga" : h < 18 ? "Magandang hapon" : "Magandang gabi";
}
