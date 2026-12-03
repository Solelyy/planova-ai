import type { PlanBlock, Prefs, Priority, Task, TaskType } from "../types";
import { toLocalInput, uid } from "./store";

/**
 * Workload intelligence + constraint-based planner. Pure functions only:
 * every result is derived from tasks + availability prefs + "now".
 *
 * Model
 * - Fixed commitments (class sessions, work shifts, meetings) occupy time:
 *   `deadline` is their start and `estHours` their duration.
 * - Flexible tasks need `estHours × (1 − progress)` of work before `deadline`.
 * - Capacity = working-hour windows, minus fixed commitments, minus a break
 *   after every 90-minute focus block.
 */

export const FIXED_TYPES: TaskType[] = ["Class session", "Work", "Meeting", "Event"];
export const HORIZON_DAYS = 7;
export const FOCUS_BLOCK_MIN = 90;
const MIN_BLOCK_MIN = 30;
const DAILY_TASK_CAP_MIN = 180; // spread non-urgent tasks: max 3h of one task per day
const STEP_MIN = 15;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface Interval {
  start: number; // epoch ms
  end: number;
}

// ---------- small helpers ----------

export const isFixed = (t: Pick<Task, "type">) => FIXED_TYPES.includes(t.type);
/** Open = still needs work. Tasks whose class deadline was removed by the professor are closed. */
export const isOpen = (t: Task) => t.progress < 100 && t.sourceStatus !== "removed";
export const ms = (local: string) => new Date(local).getTime();
const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const addDays = (t: number, n: number) => {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d.getTime();
};
const atTime = (day: number, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date(day);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};
const roundUp = (t: number, stepMin = STEP_MIN) => Math.ceil(t / (stepMin * MIN)) * stepMin * MIN;
const PRIORITY_RANK: Record<Priority, number> = { High: 0, Medium: 1, Low: 2 };

export const fmtHours = (h: number) => {
  const r = Math.round(h * 2) / 2;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}h`;
};
export const fmtDay = (t: number, now = Date.now()) => {
  const diff = Math.round((startOfDay(t) - startOfDay(now)) / DAY);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  return new Date(t).toLocaleDateString(undefined, diff < 7 && diff > 0 ? { weekday: "long" } : { weekday: "short", month: "short", day: "numeric" });
};
export const fmtClock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export const fmtRange = (start: number, end: number) => `${fmtClock(start)}–${fmtClock(end)}`;

/** Hours of work still needed for a flexible task. */
export const remainingHours = (t: Task) => (isFixed(t) ? 0 : Math.max(0, t.estHours * (1 - t.progress / 100)));
export const fixedInterval = (t: Task): Interval => ({ start: ms(t.deadline), end: ms(t.deadline) + t.estHours * HOUR });

/** Focusable minutes in a free stretch once breaks are inserted after each focus block. */
export function effectiveMinutes(lengthMin: number, breakMin: number) {
  if (lengthMin <= 0) return 0;
  const cycle = FOCUS_BLOCK_MIN + breakMin;
  const full = Math.floor((lengthMin + breakMin) / cycle);
  return full * FOCUS_BLOCK_MIN + Math.min(FOCUS_BLOCK_MIN, Math.max(0, lengthMin - full * cycle));
}

// ---------- availability ----------

export function horizon(now: number, days = HORIZON_DAYS): Interval {
  return { start: now, end: addDays(startOfDay(now), days) };
}

/** Working-hour windows between `from` and `to`, clipped to that range. */
export function workingWindows(prefs: Prefs, from: number, to: number): Interval[] {
  const out: Interval[] = [];
  for (let day = startOfDay(from); day < to; day = addDays(day, 1)) {
    if (!prefs.workingDays.includes(new Date(day).getDay())) continue;
    const start = Math.max(atTime(day, prefs.workStart), from);
    const end = Math.min(atTime(day, prefs.workEnd), to);
    if (end > start) out.push({ start, end });
  }
  return out;
}

function subtract(base: Interval[], cuts: Interval[]): Interval[] {
  let result = base;
  for (const cut of cuts) {
    const next: Interval[] = [];
    for (const iv of result) {
      if (cut.end <= iv.start || cut.start >= iv.end) next.push(iv);
      else {
        if (cut.start > iv.start) next.push({ start: iv.start, end: cut.start });
        if (cut.end < iv.end) next.push({ start: cut.end, end: iv.end });
      }
    }
    result = next;
  }
  return result;
}

const overlapMs = (a: Interval, b: Interval) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

export const fixedCommitments = (tasks: Task[]) => tasks.filter(isFixed).map((t) => ({ task: t, ...fixedInterval(t) }));

/** Free time for flexible work: working windows minus fixed commitments (and optional extra busy blocks). */
export function freeSlots(tasks: Task[], prefs: Prefs, from: number, to: number, extraBusy: Interval[] = []): Interval[] {
  const busy = [...fixedCommitments(tasks), ...extraBusy];
  return subtract(workingWindows(prefs, roundUp(from), to), busy)
    .map((s) => ({ start: roundUp(s.start), end: s.end }))
    .filter((s) => s.end - s.start >= MIN_BLOCK_MIN * MIN)
    .sort((a, b) => a.start - b.start);
}

/** Effective focus hours available in `slots` before time `until`. */
function supplyUntil(slots: Interval[], until: number, breakMin: number) {
  let minutes = 0;
  for (const s of slots) {
    if (s.start >= until) break;
    minutes += effectiveMinutes((Math.min(s.end, until) - s.start) / MIN, breakMin);
  }
  return minutes / 60;
}

// ---------- workload ----------

export type LoadStatus = "Light" | "Balanced" | "Getting full" | "Overloaded";

export interface Workload {
  capacityHours: number;
  taskHours: number;
  busyHours: number;
  committedHours: number;
  availableHours: number;
  loadPct: number;
  status: LoadStatus;
  tone: "green" | "amber" | "red";
  horizonEnd: number;
}

export function statusFor(loadPct: number): { status: LoadStatus; tone: Workload["tone"] } {
  if (loadPct > 95) return { status: "Overloaded", tone: "red" };
  if (loadPct > 75) return { status: "Getting full", tone: "amber" };
  if (loadPct > 45) return { status: "Balanced", tone: "green" };
  return { status: "Light", tone: "green" };
}

/** Next-7-days load: committed hours (task work due + fixed commitments) vs. capacity. */
export function computeWorkload(tasks: Task[], prefs: Prefs, now = Date.now()): Workload {
  const h = horizon(now);
  const windows = workingWindows(prefs, now, h.end);
  const capacityHours = windows.reduce((sum, w) => sum + effectiveMinutes((w.end - w.start) / MIN, prefs.breakMinutes), 0) / 60;
  const busyHours =
    fixedCommitments(tasks).reduce((sum, c) => sum + windows.reduce((s, w) => s + overlapMs(c, w), 0), 0) / HOUR;
  const taskHours = tasks.filter((t) => !isFixed(t) && isOpen(t) && ms(t.deadline) < h.end).reduce((s, t) => s + remainingHours(t), 0);
  const committedHours = taskHours + busyHours;
  const loadPct = capacityHours > 0 ? (committedHours / capacityHours) * 100 : committedHours > 0 ? 999 : 0;
  return {
    capacityHours,
    taskHours,
    busyHours,
    committedHours,
    availableHours: capacityHours - committedHours,
    loadPct,
    ...statusFor(loadPct),
    horizonEnd: h.end,
  };
}

// ---------- conflicts ----------

export interface Conflict {
  id: string;
  kind: "overdue" | "deadline" | "overlap" | "day";
  severity: "high" | "medium";
  title: string;
  detail: string;
  taskId?: string;
}

interface DeadlineCheck {
  task: Task;
  demand: number; // cumulative hours needed by this deadline
  supply: number; // effective free hours before this deadline
}

/**
 * Earliest-deadline-first feasibility test: for each deadline, total work due by
 * then must fit in the free time before it. Exact for preemptive single-person work.
 */
function deadlineChecks(tasks: Task[], prefs: Prefs, now: number): DeadlineCheck[] {
  const open = tasks.filter((t) => !isFixed(t) && isOpen(t) && remainingHours(t) > 0);
  const overdueHours = open.filter((t) => ms(t.deadline) <= now).reduce((s, t) => s + remainingHours(t), 0);
  const future = open.filter((t) => ms(t.deadline) > now).sort((a, b) => ms(a.deadline) - ms(b.deadline));
  if (!future.length) return [];
  const until = Math.min(ms(future[future.length - 1].deadline), now + 60 * DAY);
  const slots = freeSlots(tasks, prefs, now, until);
  let demand = overdueHours;
  return future.map((task) => {
    demand += remainingHours(task);
    return { task, demand, supply: supplyUntil(slots, ms(task.deadline), prefs.breakMinutes) };
  });
}

const atRisk = (c: DeadlineCheck) => c.demand > c.supply + 0.01;

export function detectConflicts(tasks: Task[], prefs: Prefs, now = Date.now(), planBlocks: PlanBlock[] = []): Conflict[] {
  const out: Conflict[] = [];

  for (const t of tasks) {
    if (!isFixed(t) && isOpen(t) && ms(t.deadline) <= now) {
      out.push({ id: `overdue-${t.id}`, kind: "overdue", severity: "high", taskId: t.id, title: `${t.title} is overdue`, detail: `It was due ${fmtDay(ms(t.deadline), now)} with ${fmtHours(remainingHours(t))} of work left. Update the deadline or mark it done.` });
    }
  }

  for (const c of deadlineChecks(tasks, prefs, now)) {
    if (!atRisk(c)) continue;
    const short = c.demand - c.supply;
    out.push({
      id: `deadline-${c.task.id}`,
      kind: "deadline",
      severity: "high",
      taskId: c.task.id,
      title: `${c.task.title} is at risk`,
      detail: `Work due by ${fmtDay(ms(c.task.deadline), now)} needs ${fmtHours(c.demand)}, but only ${fmtHours(c.supply)} is free before then — ${fmtHours(short)} short.`,
    });
  }

  const fixed = fixedCommitments(tasks).filter((c) => c.end > now).sort((a, b) => a.start - b.start);
  for (let i = 0; i < fixed.length; i++) {
    for (let j = i + 1; j < fixed.length && fixed[j].start < fixed[i].end; j++) {
      out.push({ id: `overlap-${fixed[i].task.id}-${fixed[j].task.id}`, kind: "overlap", severity: "medium", title: "Overlapping commitments", detail: `${fixed[i].task.title} and ${fixed[j].task.title} overlap ${fmtDay(fixed[j].start, now)} at ${fmtClock(fixed[j].start)}.` });
    }
  }

  // Days where approved plan sessions + commitments exceed that day's capacity
  // (happens after availability changes or manual plan edits).
  const h = horizon(now);
  for (let day = startOfDay(now); day < h.end; day = addDays(day, 1)) {
    const next = addDays(day, 1);
    const window = workingWindows(prefs, Math.max(day, now), next)[0];
    const capacity = window ? effectiveMinutes((window.end - window.start) / MIN, prefs.breakMinutes) / 60 : 0;
    const dayIv = { start: Math.max(day, now), end: next };
    const planned =
      planBlocks.filter((b) => !b.done).reduce((s, b) => s + overlapMs({ start: ms(b.start), end: ms(b.end) }, dayIv), 0) / HOUR +
      (window ? fixed.reduce((s, c) => s + overlapMs(c, window), 0) / HOUR : 0);
    if (planned > 0 && planned > capacity + 0.25) {
      const label = fmtDay(day, now);
      out.push({ id: `day-${day}`, kind: "day", severity: "medium", title: `${label[0].toUpperCase()}${label.slice(1)} is overloaded`, detail: `You have ${fmtHours(planned)} planned with only ${fmtHours(capacity)} available.` });
    }
  }

  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1));
}

// ---------- plan generation (rule-based) ----------

export interface PlanDraft {
  blocks: PlanBlock[];
  unscheduled: { taskId: string; title: string; hours: number }[];
  summary: string;
  source: "gemini" | "rules";
  note?: string; // e.g. why Gemini wasn't used
  model?: string; // Gemini model that produced it
}

const toBlock = (task: Task, start: number, end: number, reason: string): PlanBlock => ({
  id: uid(),
  taskId: task.id,
  title: task.title,
  start: toLocalInput(new Date(start)),
  end: toLocalInput(new Date(end)),
  reason,
});

function reasonFor(task: Task, at: number, now: number, splitDays: boolean) {
  const due = ms(task.deadline);
  if (due <= now) return "Overdue — catching up first";
  const day = fmtDay(due, at);
  const base = Math.round((startOfDay(due) - startOfDay(at)) / DAY) <= 1 ? `Due ${day} — earliest deadline` : `Due ${day} · ${task.priority.toLowerCase()} priority`;
  return splitDays ? `${base} · spread out to avoid cramming` : base;
}

/** Hours scheduled per task in a set of blocks. */
export function scheduledHours(blocks: PlanBlock[]) {
  const map = new Map<string, number>();
  for (const b of blocks) map.set(b.taskId, (map.get(b.taskId) ?? 0) + (ms(b.end) - ms(b.start)) / HOUR);
  return map;
}

export function unscheduledFor(tasks: Task[], blocks: PlanBlock[], now: number): PlanDraft["unscheduled"] {
  const done = scheduledHours(blocks);
  return tasks
    .filter((t) => !isFixed(t) && isOpen(t) && (ms(t.deadline) < horizon(now).end || ms(t.deadline) <= now))
    .map((t) => ({ taskId: t.id, title: t.title, hours: remainingHours(t) - (done.get(t.id) ?? 0) }))
    .filter((u) => u.hours > 0.24);
}

/**
 * Greedy constraint planner over the next 7 days:
 * earliest deadline first (overdue → deadline → priority → bigger task),
 * 90-minute max focus blocks, a break after each block, and at most 3h of the
 * same task per day unless it's due within 2 days.
 */
export function generateRulePlan(tasks: Task[], prefs: Prefs, now = Date.now()): PlanDraft {
  const h = horizon(now);
  const slots = freeSlots(tasks, prefs, now, h.end);
  const items = tasks
    .filter((t) => !isFixed(t) && isOpen(t) && remainingHours(t) > 0)
    .map((task) => ({ task, left: Math.ceil((remainingHours(task) * 60) / STEP_MIN) * STEP_MIN, perDay: new Map<number, number>(), days: new Set<number>() }));

  const blocks: PlanBlock[] = [];
  for (const slot of slots) {
    let cursor = slot.start;
    while (slot.end - cursor >= Math.min(MIN_BLOCK_MIN, STEP_MIN) * MIN) {
      const day = startOfDay(cursor);
      const candidates = items.filter((it) => {
        if (it.left <= 0) return false;
        const due = ms(it.task.deadline);
        if (due > now && due <= cursor) return false; // its deadline already passed in this plan
        const urgent = due <= now || due - cursor <= 2 * DAY;
        return urgent || (it.perDay.get(day) ?? 0) < DAILY_TASK_CAP_MIN;
      });
      if (!candidates.length) break;
      candidates.sort((a, b) => {
        const ao = ms(a.task.deadline) <= now ? 0 : 1;
        const bo = ms(b.task.deadline) <= now ? 0 : 1;
        return ao - bo || ms(a.task.deadline) - ms(b.task.deadline) || PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority] || b.left - a.left;
      });
      let it: (typeof items)[number] | null = null;
      let len = 0;
      for (const c of candidates) {
        const due = ms(c.task.deadline);
        const urgent = due <= now || due - cursor <= 2 * DAY;
        const roomMin = (Math.min(slot.end, due > now ? due : slot.end) - cursor) / MIN;
        const capLeft = urgent ? Infinity : DAILY_TASK_CAP_MIN - (c.perDay.get(day) ?? 0);
        const fit = Math.floor(Math.min(c.left, FOCUS_BLOCK_MIN, roomMin, capLeft) / STEP_MIN) * STEP_MIN;
        if (fit >= Math.min(MIN_BLOCK_MIN, c.left)) {
          it = c;
          len = fit;
          break;
        }
      }
      if (!it) break;
      it.days.add(day);
      blocks.push(toBlock(it.task, cursor, cursor + len * MIN, reasonFor(it.task, cursor, now, it.days.size > 1)));
      it.left -= len;
      it.perDay.set(day, (it.perDay.get(day) ?? 0) + len);
      cursor += (len + prefs.breakMinutes) * MIN;
    }
  }

  const unscheduled = unscheduledFor(tasks, blocks, now);
  return { blocks, unscheduled, summary: summarize(blocks, unscheduled, prefs), source: "rules" };
}

export function summarize(blocks: PlanBlock[], unscheduled: PlanDraft["unscheduled"], prefs: Prefs) {
  if (!blocks.length && !unscheduled.length) return "Nothing needs scheduling right now — your open tasks are covered.";
  const hours = blocks.reduce((s, b) => s + (ms(b.end) - ms(b.start)) / HOUR, 0);
  const days = new Set(blocks.map((b) => b.start.slice(0, 10))).size;
  let text = `${fmtHours(hours)} of focused work across ${days} day${days === 1 ? "" : "s"}, earliest deadlines first, with ${prefs.breakMinutes}-minute breaks between sessions and fixed commitments left untouched.`;
  if (unscheduled.length) text += ` ${fmtHours(unscheduled.reduce((s, u) => s + u.hours, 0))} doesn't fit before its deadline — consider extending a deadline, lowering an estimate, or adding available hours.`;
  return text;
}

// ---------- validation (AI output + manual edits) ----------

export interface BlockIssue {
  level: "error" | "warning";
  message: string;
}

/**
 * Per-block problems. Errors (invalid times, overlaps, unknown task) block approval;
 * warnings (outside working hours, after the deadline) are shown but allowed.
 */
export function validateBlocks(blocks: PlanBlock[], tasks: Task[], prefs: Prefs, now = Date.now()): Record<string, BlockIssue> {
  const issues: Record<string, BlockIssue> = {};
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const fixed = fixedCommitments(tasks);
  const windows = workingWindows(prefs, startOfDay(now), horizon(now, 60).end);
  const sorted = [...blocks].sort((a, b) => ms(a.start) - ms(b.start));
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i];
    const iv = { start: ms(b.start), end: ms(b.end) };
    const task = byId.get(b.taskId);
    if (!task || isFixed(task)) issues[b.id] = { level: "error", message: "Unknown task" };
    else if (!(iv.end > iv.start) || Number.isNaN(iv.start)) issues[b.id] = { level: "error", message: "End must be after start" };
    else if (iv.end <= now) issues[b.id] = { level: "error", message: "This time has already passed" };
    else if (i > 0 && ms(sorted[i - 1].end) > iv.start) issues[b.id] = { level: "error", message: `Overlaps “${sorted[i - 1].title}”` };
    else {
      const clash = fixed.find((c) => overlapMs(c, iv) > 0);
      if (clash) issues[b.id] = { level: "error", message: `Overlaps ${clash.task.title}` };
      else if (!windows.some((w) => iv.start >= w.start && iv.end <= w.end)) issues[b.id] = { level: "warning", message: "Outside your working hours" };
      else if (iv.end > ms(task.deadline) && ms(task.deadline) > now) issues[b.id] = { level: "warning", message: "Ends after the deadline" };
    }
  }
  return issues;
}

// ---------- "Can I take this on?" ----------

export type FitVerdict = "Fits" | "Tight" | "Overload";

export interface FitResult {
  verdict: FitVerdict;
  tone: "green" | "amber" | "red";
  reason: string;
  bestWindow?: string;
  hours: number;
  deadline: number;
  title: string;
  slackHours: number;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// Filipino weekday names (Linggo = Sunday), indexed like Date#getDay().
const FIL_WEEKDAYS = [/\blinggo\b/, /\blunes\b/, /\bmartes\b/, /\bmiyerkol?es\b|\bmiyerkules\b/, /\bhuwebes\b/, /\bbiyernes\b/, /\bsabado\b/];
const WEEKDAY_RE = WEEKDAYS.map((d) => new RegExp(`\\b${d.slice(0, 3)}(${d.slice(3)}|s)?\\b`));

/** Start of the day mentioned in text ("today", "tomorrow", "Friday", "next week", "Dec 12"), or undefined. */
export function parseDay(lower: string, now = Date.now()): number | undefined {
  const today = startOfDay(now);
  if (/\b(today|tonight|this (morning|afternoon|evening)|ngayon|ngayong araw|mamaya|mamayang gabi)\b/.test(lower)) return today;
  if (/\b(tomorrow|bukas)\b/.test(lower)) return addDays(today, 1);
  if (/\b(makalawa|sa makalawa)\b/.test(lower)) return addDays(today, 2);
  if (/\b(next week|susunod na linggo|sa isang linggo)\b/.test(lower)) return addDays(today, 7);
  if (/\bngayong linggo\b/.test(lower)) return addDays(today, (7 - new Date(now).getDay()) % 7);
  const fil = FIL_WEEKDAYS.findIndex((re) => re.test(lower));
  if (fil >= 0) return addDays(today, (fil - new Date(now).getDay() + 7) % 7);
  if (/\bthis week(end)?\b/.test(lower)) return addDays(today, (7 - new Date(now).getDay()) % 7); // through Sunday
  const wd = WEEKDAY_RE.findIndex((re) => re.test(lower));
  if (wd >= 0) {
    const delta = (wd - new Date(now).getDay() + 7) % 7;
    return addDays(today, /\bnext\s+[a-z]+day\b/.test(lower) && delta === 0 ? 7 : delta);
  }
  const md = lower.match(new RegExp(`\\b(${MONTHS.join("|")})[a-z]*\\.?\\s+(\\d{1,2})\\b`));
  if (md) {
    const d = new Date(today);
    d.setMonth(MONTHS.indexOf(md[1]), parseInt(md[2], 10));
    if (d.getTime() < today) d.setFullYear(d.getFullYear() + 1);
    return startOfDay(d.getTime());
  }
  return undefined;
}

export interface ParsedEvent {
  title: string;
  type: TaskType;
  start?: number;
  end?: number;
  missing?: "time";
}

const DAY_PARTS: [RegExp, number, number][] = [
  [/\b(all day|whole day)\b/, -1, -1],
  [/\b(tonight|night)\b/, 18, 23],
  [/\bevening\b/, 18, 21],
  [/\bafternoon\b/, 13, 17],
  [/\bmorning\b/, 8, 12],
  [/\b(noon|lunch)\b/, 12, 13],
];
const DEFAULT_EVENT_HOURS: Partial<Record<TaskType, number>> = { Work: 4, Meeting: 1, "Class session": 1.5, Event: 3 };
const MER = "(a\\.?m\\.?|p\\.?m\\.?)";

function to24(h: number, mer: string | undefined) {
  if (!mer) return h;
  const pm = mer.startsWith("p");
  if (pm && h < 12) return h + 12;
  if (!pm && h === 12) return 0;
  return h;
}
/** Without am/pm, 1–6 reads as afternoon and 7–11 as morning (typical class/work hours). */
const guess24 = (h: number) => (h >= 1 && h <= 6 ? h + 12 : h);

/**
 * Clock time(s) in text, as hours from midnight: "2–8 PM", "8am", "at 3:30", "alas 8 ng umaga".
 * `end` is set only for ranges. Returns null when no time is mentioned.
 */
export function parseClock(text: string): { start: number; end?: number } | null {
  const lower = text.toLowerCase().replace(/[–—]/g, "-");
  const range = lower.match(new RegExp(`\\b(\\d{1,2})(?::(\\d{2}))?\\s*${MER}?\\s*(?:-|to|until|till|hanggang)\\s*(\\d{1,2})(?::(\\d{2}))?\\s*${MER}?`));
  if (range) {
    const [, h1, m1, a1, h2, m2, a2] = range;
    let e = a2 ? to24(+h2, a2) : guess24(+h2);
    let s = a1 ? to24(+h1, a1) : a2 ? to24(+h1, a2) : guess24(+h1);
    if (!a1 && a2 && s >= e) s = to24(+h1, a2.startsWith("p") ? "am" : "pm");
    if (e <= s && e < 12) e += 12;
    return { start: s + (m1 ? +m1 / 60 : 0), end: e + (m2 ? +m2 / 60 : 0) };
  }
  const single = lower.match(new RegExp(`\\b(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*${MER}`)) ?? lower.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\b/);
  if (single) {
    const [, h1, m1, a1] = single;
    return { start: (a1 ? to24(+h1, a1) : guess24(+h1)) + (m1 ? +m1 / 60 : 0) };
  }
  const alas = lower.match(/\balas[\s-]?(\d{1,2})(?::(\d{2}))?(?:\s*(?:ng|sa)\s*(umaga|tanghali|hapon|gabi))?/);
  if (alas) {
    const h = +alas[1];
    const part = alas[3];
    const h24 = part === "umaga" ? (h === 12 ? 0 : h) : part === "hapon" || part === "gabi" ? (h < 12 ? h + 12 : h) : part === "tanghali" ? 12 : guess24(h);
    return { start: h24 + (alas[2] ? +alas[2] / 60 : 0) };
  }
  return null;
}

export function eventTypeFor(lower: string): TaskType {
  if (/\b(work|shift|job|duty|part[- ]?time)\b/.test(lower)) return "Work";
  if (/\b(meeting|meet|consult(ation)?|call|interview|defense)\b/.test(lower)) return "Meeting";
  if (/\b(class|lecture|lab|seminar|review class)\b/.test(lower)) return "Class session";
  return "Event";
}

/**
 * Natural events → fixed commitment: "work Saturday 2–8 PM", "gala Friday night",
 * "meeting tomorrow at 3pm for 2 hours", "family lunch Sunday". Returns null if no day/time is mentioned.
 */
export function parseEvent(text: string, prefs: Prefs, now = Date.now()): ParsedEvent | null {
  const lower = text.toLowerCase().replace(/[–—]/g, "-");
  const type = eventTypeFor(lower);
  let day = parseDay(lower, now);
  let startH: number | undefined;
  let endH: number | undefined;

  const clock = parseClock(lower);
  if (clock?.end !== undefined) {
    startH = clock.start;
    endH = clock.end;
  } else if (clock) {
    startH = clock.start;
    const dur = lower.match(/\bfor\s+(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)\b/);
    const quick = /\b(appointment|check-?up|dentist|doctor|clinic)\b/.test(lower);
    const hours = dur ? (dur[2].startsWith("m") ? +dur[1] / 60 : +dur[1]) : quick ? 1 : DEFAULT_EVENT_HOURS[type] ?? 2;
    endH = startH + hours;
  } else {
    const part = DAY_PARTS.find(([re]) => re.test(lower));
    if (part) {
      const [, s, e] = part;
      const toH = (hhmm: string) => +hhmm.split(":")[0] + +hhmm.split(":")[1] / 60;
      startH = s < 0 ? toH(prefs.workStart) : s;
      endH = e < 0 ? toH(prefs.workEnd) : e;
      if (/\btonight\b/.test(lower) && day === undefined) day = startOfDay(now);
    }
  }

  const hasTime = startH !== undefined;
  if (day === undefined && !hasTime) return null;

  const title = cleanEventTitle(text) || (type === "Event" ? "Personal event" : type === "Class session" ? "Class" : type);
  if (!hasTime) return { title, type, missing: "time" };

  const at = (d: number, h: number) => d + Math.round(h * 60) * MIN; // h may exceed 24 (past midnight)
  if (day === undefined) {
    day = startOfDay(now);
    if (at(day, startH) <= now) day = addDays(day, 1);
  }
  return { title, type, start: at(day, startH), end: at(day, endH) };
}

export function cleanEventTitle(text: string) {
  let t = text
    .replace(/[–—]/g, "-")
    .replace(/^\s*(hey|hi|please|pls)[,\s]+/i, "")
    .replace(/^\s*(i\s+(have|have got|got|need to go to|'ll be at|will be at|am going to)|i've got|there'?s|there is|add|schedule|put|block( off)?|my|a|an)\s+/i, "")
    .replace(/^\s*(a|an|the|my)\s+/i, "")
    .replace(new RegExp(`\\b(from\\s+)?\\d{1,2}(:\\d{2})?\\s*${MER}?\\s*(-|to|until|till)\\s*\\d{1,2}(:\\d{2})?\\s*${MER}?`, "gi"), "")
    .replace(new RegExp(`\\b(at\\s+)?\\d{1,2}(:\\d{2})?\\s*${MER}`, "gi"), "")
    .replace(/\bat\s+\d{1,2}(:\d{2})?\b/gi, "")
    .replace(/\bfor\s+\d+(\.\d+)?\s*(h|hr|hrs|hours?|m|min|mins|minutes?)\b/gi, "")
    .replace(/\b(on|this|next|from|every)\b/gi, "")
    .replace(/\b(today|tonight|tomorrow|night|evening|afternoon|morning|noon|all day|whole day|next week)\b/gi, "")
    .replace(new RegExp(`\\b(${WEEKDAYS.map((d) => `${d.slice(0, 3)}(${d.slice(3)}|s)?`).join("|")})\\b`, "gi"), "")
    .replace(new RegExp(`\\b(${MONTHS.join("|")})[a-z]*\\.?\\s+\\d{1,2}\\b`, "gi"), "")
    .replace(/[.!?,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  t = t.replace(/^(at|in|to)\s+/i, "").trim();
  return t ? (t[0].toUpperCase() + t.slice(1)).slice(0, 60) : "";
}

export interface ParsedCommitment {
  title: string;
  hours?: number;
  deadline: number;
  deadlineGiven: boolean;
}

/** Offline parser: "3-hour group project by Friday", "90 min reading tomorrow", "5h essay due Dec 12". */
export function parseCommitment(text: string, prefs: Prefs, now = Date.now()): ParsedCommitment {
  const lower = text.toLowerCase();
  let hours: number | undefined;
  const h = lower.match(/(\d+(?:\.\d+)?)\s*-?\s*(?:h|hr|hrs|hour|hours)\b/);
  const m = lower.match(/(\d+)\s*-?\s*(?:m|min|mins|minute|minutes)\b/);
  if (h) hours = parseFloat(h[1]);
  if (m) hours = (hours ?? 0) + parseInt(m[1], 10) / 60;

  const endOf = (day: number) => atTime(day, "23:59");
  const today = startOfDay(now);
  const day = parseDay(lower, now);
  let deadline = day === undefined ? undefined : endOf(day);
  const deadlineGiven = deadline !== undefined;
  if (deadline === undefined) deadline = endOf(addDays(today, HORIZON_DAYS - 1));
  if (deadline <= now) deadline = endOf(addDays(today, 1));

  const title =
    text
      .replace(/(\d+(?:\.\d+)?)\s*-?\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes)\b/gi, "")
      .replace(/\b(by|due|before|on|until)\b.*$/i, "")
      .replace(/\s+/g, " ")
      .trim() || "New commitment";
  return { title: title[0].toUpperCase() + title.slice(1), hours, deadline, deadlineGiven };
}

const hypothetical = (title: string, hours: number, deadline: number): Task => ({
  id: "__candidate",
  ownerId: "",
  title,
  type: "Assignment",
  deadline: toLocalInput(new Date(deadline)),
  estHours: hours,
  priority: "Medium",
  progress: 0,
  createdAt: "",
  updatedAt: "",
});

/** Test a new commitment against real availability without changing anything. */
export function checkFit(input: { title: string; hours: number; deadline: number }, tasks: Task[], prefs: Prefs, now = Date.now()): FitResult {
  const candidate = hypothetical(input.title, input.hours, input.deadline);
  const withNew = [...tasks, candidate];
  const before = new Set(deadlineChecks(tasks, prefs, now).filter(atRisk).map((c) => c.task.id));
  const after = deadlineChecks(withNew, prefs, now);
  const newlyAtRisk = after.filter((c) => atRisk(c) && !before.has(c.task.id));
  const mine = after.find((c) => c.task.id === candidate.id);
  const slackHours = mine ? mine.supply - mine.demand : 0;
  const dueLabel = fmtDay(input.deadline, now);
  const base = { hours: input.hours, deadline: input.deadline, title: input.title, slackHours };

  const plan = generateRulePlan(withNew, prefs, now);
  const firstBlocks = plan.blocks.filter((b) => b.taskId === candidate.id).slice(0, 2);
  const bestWindow = firstBlocks.length
    ? firstBlocks.map((b) => `${fmtDay(ms(b.start), now)} ${fmtRange(ms(b.start), ms(b.end))}`).join(" and ")
    : undefined;

  if (newlyAtRisk.length) {
    const own = newlyAtRisk.find((c) => c.task.id === candidate.id);
    const other = newlyAtRisk.find((c) => c.task.id !== candidate.id);
    const reason = own
      ? `It needs ${fmtHours(input.hours)} by ${dueLabel}, but after your current work only ${fmtHours(Math.max(0, own.supply - (own.demand - input.hours)))} is free before then.${other ? ` It would also put ${other.task.title} at risk.` : ""}`
      : `Adding ${fmtHours(input.hours)} would push ${other.task.title} past its deadline.`;
    return { ...base, verdict: "Overload", tone: "red", reason };
  }

  const load = computeWorkload(input.deadline < horizon(now).end ? withNew : tasks, prefs, now);
  if (before.size) {
    return { ...base, verdict: "Tight", tone: "amber", bestWindow, reason: `It fits on its own, but ${before.size} existing task${before.size > 1 ? "s are" : " is"} already at risk — sort those out first.` };
  }
  if (slackHours < Math.max(2, input.hours * 0.5) || load.loadPct > 90) {
    return { ...base, verdict: "Tight", tone: "amber", bestWindow, reason: `This fits, but leaves only ${fmtHours(Math.max(0, slackHours))} free before ${dueLabel}${load.loadPct > 90 ? ` and your week would be ${Math.round(load.loadPct)}% full` : ""}.` };
  }
  return { ...base, verdict: "Fits", tone: "green", bestWindow, reason: `You'd still have ${fmtHours(slackHours)} free before ${dueLabel}. Your week would be ${Math.round(load.loadPct)}% full.` };
}

// ---------- today ----------

export interface TimelineItem {
  key: string;
  kind: "session" | "commitment" | "break";
  title: string;
  start: number;
  end: number;
  blockId?: string;
  taskId?: string;
  done: boolean;
  detail: string;
}

/** Today's sessions, fixed commitments and the breaks between sessions. */
export function todayTimeline(blocks: PlanBlock[], tasks: Task[], now = Date.now()): TimelineItem[] {
  const day = startOfDay(now);
  const next = addDays(day, 1);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const items: TimelineItem[] = [];
  for (const b of blocks) {
    const start = ms(b.start);
    if (start < day || start >= next || !byId.has(b.taskId)) continue;
    const task = byId.get(b.taskId);
    const minutes = Math.round((ms(b.end) - start) / MIN);
    items.push({ key: b.id, kind: "session", title: b.title, start, end: ms(b.end), blockId: b.id, taskId: b.taskId, done: Boolean(b.done) || task.progress >= 100, detail: `${minutes} min focus block` });
  }
  for (const c of fixedCommitments(tasks)) {
    if (c.start < day || c.start >= next) continue;
    items.push({ key: c.task.id, kind: "commitment", title: c.task.title, start: c.start, end: c.end, taskId: c.task.id, done: c.end <= now, detail: `${c.task.type} · ${fmtRange(c.start, c.end)}` });
  }
  items.sort((a, b) => a.start - b.start);
  const withBreaks: TimelineItem[] = [];
  items.forEach((item, i) => {
    const prev = items[i - 1];
    if (prev && prev.kind === "session" && item.kind === "session") {
      const gap = (item.start - prev.end) / MIN;
      if (gap >= 10 && gap <= 90) withBreaks.push({ key: `break-${item.key}`, kind: "break", title: gap >= 45 ? "Meal & reset" : "Break", start: prev.end, end: item.start, done: item.start <= now, detail: `${Math.round(gap)} min break` });
    }
    withBreaks.push(item);
  });
  return withBreaks;
}

/** Past sessions that weren't marked done while their task is still open. */
export function missedBlocks(blocks: PlanBlock[], tasks: Task[], now = Date.now()) {
  const open = new Set(tasks.filter((t) => !isFixed(t) && isOpen(t)).map((t) => t.id));
  return blocks.filter((b) => !b.done && ms(b.end) <= now && open.has(b.taskId));
}

// ---------- assistant helpers ----------

export interface DayBreakdown {
  day: number;
  capacityHours: number;
  sessionHours: number;
  commitmentHours: number;
  loadPct: number;
  sessions: PlanBlock[];
  commitments: { task: Task; start: number; end: number }[];
  due: Task[];
}

/** What fills a given day: planned sessions, fixed commitments and deadlines, vs. that day's capacity. */
export function dayBreakdown(day: number, blocks: PlanBlock[], tasks: Task[], prefs: Prefs, now = Date.now()): DayBreakdown {
  const start = startOfDay(day);
  const next = addDays(start, 1);
  const from = Math.max(start, start === startOfDay(now) ? now : start);
  const window = workingWindows(prefs, from, next)[0];
  const capacityHours = window ? effectiveMinutes((window.end - window.start) / MIN, prefs.breakMinutes) / 60 : 0;
  const sessions = blocks.filter((b) => !b.done && ms(b.start) >= start && ms(b.start) < next && ms(b.end) > now);
  const commitments = fixedCommitments(tasks).filter((c) => c.start < next && c.end > start && c.end > now);
  const sessionHours = sessions.reduce((s, b) => s + (ms(b.end) - ms(b.start)) / HOUR, 0);
  const commitmentHours = commitments.reduce((s, c) => s + overlapMs(c, { start: from, end: next }), 0) / HOUR;
  const due = tasks.filter((t) => !isFixed(t) && isOpen(t) && ms(t.deadline) >= start && ms(t.deadline) < next);
  const used = sessionHours + (window ? commitments.reduce((s, c) => s + overlapMs(c, window), 0) / HOUR : 0);
  const loadPct = capacityHours > 0 ? (used / capacityHours) * 100 : used > 0 ? 999 : 0;
  return { day: start, capacityHours, sessionHours, commitmentHours, loadPct, sessions, commitments, due };
}

export const dayStart = startOfDay;

export interface SessionMove {
  blockId: string;
  title: string;
  from: { start: string; end: string };
  to?: { start: string; end: string };
  late?: boolean; // only fits after the task's deadline
}

/**
 * Re-place sessions (e.g. ones that clash with a new commitment) into the earliest
 * free time that doesn't touch `kept` sessions, keeping their length and a break
 * on each side. `avoid` excludes extra intervals (e.g. a packed day).
 */
export function rescheduleBlocks(toMove: PlanBlock[], kept: PlanBlock[], tasks: Task[], prefs: Prefs, now = Date.now(), avoid: Interval[] = []) {
  const placed: PlanBlock[] = [];
  const moves: SessionMove[] = [];
  const pad = prefs.breakMinutes * MIN;
  const end = horizon(now).end;
  for (const b of [...toMove].sort((a, c) => a.start.localeCompare(c.start))) {
    const len = ms(b.end) - ms(b.start);
    const busy = [...kept, ...placed].map((x) => ({ start: ms(x.start) - pad, end: ms(x.end) + pad }));
    const slots = freeSlots(tasks, prefs, now, end, [...busy, ...avoid]);
    const task = tasks.find((t) => t.id === b.taskId);
    const due = task && ms(task.deadline) > now ? ms(task.deadline) : end;
    const onTime = slots.find((s) => s.start + len <= Math.min(s.end, due));
    const late = onTime ? undefined : slots.find((s) => s.end - s.start >= len);
    const slot = onTime ?? late;
    const move: SessionMove = { blockId: b.id, title: b.title, from: { start: b.start, end: b.end } };
    if (slot) {
      const moved = { ...b, start: toLocalInput(new Date(slot.start)), end: toLocalInput(new Date(slot.start + len)), reason: "Moved to keep your schedule conflict-free" };
      placed.push(moved);
      move.to = { start: moved.start, end: moved.end };
      move.late = !onTime;
    }
    moves.push(move);
  }
  return { placed, moves };
}
