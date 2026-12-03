import type { DeadlineKind, PlanBlock, PostedDeadline, Prefs, Task, TaskType } from "../types";
import {
  cleanEventTitle, dayStart, eventTypeFor, fixedInterval, fmtClock, fmtDay, fmtRange, isFixed, ms, parseClock, parseDay,
} from "./scheduler";

/**
 * Helpers for the assistant's schedule-editing actions: a catalog of everything the
 * user may change, strict matching from natural language (English + Taglish), and
 * parsing of professor "post a deadline" requests. Nothing here writes data.
 */

export type ItemKind = "task" | "commitment" | "session" | "section_deadline";

export interface ItemRef {
  kind: ItemKind;
  id: string;
}

export interface Item {
  ref: ItemRef;
  title: string;
  type: string; // task type, "session" or deadline kind
  start: number;
  end?: number;
  label: string; // human description used in questions and previews
  sectionId?: string;
}

export interface OwnSection {
  id: string;
  name: string;
  subject: string;
  code: string;
  studentIds: string[];
}

const KIND_LABEL: Record<DeadlineKind, string> = { exam: "Exam", quiz: "Quiz", assignment: "Assignment", project: "Project" };
export const kindLabel = (k?: DeadlineKind) => KIND_LABEL[k ?? "assignment"];

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function describeTask(t: Task, now = Date.now()) {
  if (isFixed(t)) {
    const iv = fixedInterval(t);
    return `${t.title} · ${t.type.toLowerCase()} · ${cap(fmtDay(iv.start, now))} ${fmtRange(iv.start, iv.end)}`;
  }
  return `${t.title} · due ${fmtDay(ms(t.deadline), now)} ${fmtClock(ms(t.deadline))}`;
}

export const describeSession = (b: PlanBlock, now = Date.now()) => `${b.title} · focus session · ${cap(fmtDay(ms(b.start), now))} ${fmtRange(ms(b.start), ms(b.end))}`;

export function describeDeadline(d: PostedDeadline, sections: OwnSection[], now = Date.now()) {
  const s = sections.find((x) => x.id === d.sectionId);
  const time = d.endsAt ? fmtRange(ms(d.due), ms(d.endsAt)) : fmtClock(ms(d.due));
  return `${kindLabel(d.kind)}: ${d.title} · ${s?.name ?? "section"} · ${cap(fmtDay(ms(d.due), now))} ${time}`;
}

/** Everything the current user may remove or replace. */
export function catalog(input: { tasks: Task[]; blocks: PlanBlock[]; deadlines: PostedDeadline[]; sections: OwnSection[]; now: number }): Item[] {
  const { tasks, blocks, deadlines, sections, now } = input;
  const items: Item[] = [];
  for (const t of tasks) {
    if (t.sourceStatus === "removed") continue;
    if (isFixed(t)) {
      const iv = fixedInterval(t);
      if (iv.end <= now) continue;
      items.push({ ref: { kind: "commitment", id: t.id }, title: t.title, type: t.type, start: iv.start, end: iv.end, label: describeTask(t, now) });
    } else {
      items.push({ ref: { kind: "task", id: t.id }, title: t.title, type: t.type, start: ms(t.deadline), label: describeTask(t, now) });
    }
  }
  for (const b of blocks) {
    if (b.done || ms(b.end) <= now) continue;
    items.push({ ref: { kind: "session", id: b.id }, title: b.title, type: "session", start: ms(b.start), end: ms(b.end), label: describeSession(b, now) });
  }
  for (const d of deadlines) {
    items.push({ ref: { kind: "section_deadline", id: d.id }, title: d.title, type: d.kind ?? "assignment", start: ms(d.due), end: d.endsAt ? ms(d.endsAt) : undefined, label: describeDeadline(d, sections, now), sectionId: d.sectionId });
  }
  return items;
}

// ---------- matching ----------

const STOP = new Set([
  "my", "the", "a", "an", "this", "that", "on", "at", "in", "for", "from", "to", "of", "and", "please", "pls", "with",
  "ko", "mo", "yung", "iyong", "ung", "ang", "ng", "sa", "na", "nga", "po", "naman", "lang", "ba", "akin", "aking", "kong",
  "today", "tonight", "tomorrow", "bukas", "ngayon", "mamaya", "next", "week", "upcoming", "am", "pm", "alas", "umaga", "hapon", "gabi",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "mon", "tue", "tues", "wed", "thu", "thurs", "fri", "sat", "sun",
  "lunes", "martes", "miyerkules", "miyerkoles", "huwebes", "biyernes", "sabado", "linggo",
  "session", "sessions", "focus", "block", "task", "tasks", "item", "event", "schedule", "sched", "deadline", "deadlines", "due",
  "work", "shift", "trabaho", "meeting", "miting", "class", "klase", "commitment",
]);

const TYPE_HINTS: { re: RegExp; test: (i: Item) => boolean }[] = [
  { re: /\b(session|sessions|focus block|study block)\b/, test: (i) => i.ref.kind === "session" },
  { re: /\b(work|shift|trabaho|duty)\b/, test: (i) => i.type === "Work" },
  { re: /\b(meeting|miting|consultation|interview)\b/, test: (i) => i.type === "Meeting" },
  // "class" means a class session; posted section deadlines are matched by "deadline", "quiz", "exam" instead.
  { re: /\b(class|klase|lecture)\b/, test: (i) => i.type === "Class session" },
  { re: /\b(quiz)\b/, test: (i) => i.type === "quiz" || i.type === "Quiz" || /quiz/i.test(i.title) },
  { re: /\b(exam|long test|midterm|finals?)\b/, test: (i) => i.type === "exam" || i.type === "Exam" || /exam|midterm|final/i.test(i.title) },
  { re: /\b(deadline|due)\b/, test: (i) => i.ref.kind === "task" || i.ref.kind === "section_deadline" },
];

const tokens = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+(am|pm)?$/.test(w));

/**
 * Items matching a description such as "my work shift on Saturday" or "yung meeting bukas 3pm".
 * Every stated constraint (day, time, type, name words) must hold. Returns all best matches —
 * the caller asks the user to choose when there's more than one, and never guesses.
 */
export function matchItems(description: string, items: Item[], now = Date.now()): Item[] {
  const lower = description.toLowerCase();
  const day = parseDay(lower, now);
  const clock = parseClock(lower);
  const hints = TYPE_HINTS.filter((h) => h.re.test(lower));
  const words = tokens(lower);
  if (day === undefined && !clock && !hints.length && !words.length) return [];

  const scored = items
    .filter((i) => day === undefined || dayStart(i.start) === day)
    .filter((i) => {
      if (!clock) return true;
      const d = new Date(i.start);
      return Math.abs(d.getHours() + d.getMinutes() / 60 - clock.start) < 0.26;
    })
    .filter((i) => hints.every((h) => h.test(i)))
    .map((i) => {
      const title = i.title.toLowerCase();
      const score = words.filter((w) => title.includes(w) || title.split(/\W+/).some((t) => t.length >= 4 && (t.startsWith(w) || w.startsWith(t)))).length;
      return { i, score };
    })
    .filter((x) => !words.length || x.score > 0);
  if (!scored.length) return [];
  const best = Math.max(...scored.map((x) => x.score));
  return scored.filter((x) => x.score === best).map((x) => x.i).sort((a, b) => a.start - b.start);
}

/** Find an open task by name, for "replace my Capstone session with Data Structures review". */
export function matchTask(description: string, tasks: Task[]): Task[] {
  const words = tokens(description);
  if (!words.length) return [];
  const scored = tasks
    .filter((t) => !isFixed(t) && t.progress < 100 && t.sourceStatus !== "removed")
    .map((t) => ({ t, score: words.filter((w) => t.title.toLowerCase().includes(w)).length }))
    .filter((x) => x.score > 0);
  const best = Math.max(0, ...scored.map((x) => x.score));
  return scored.filter((x) => x.score === best).map((x) => x.t);
}

// ---------- sections ----------

const normKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Optimal-string-alignment distance (Levenshtein + adjacent swaps), so "SBIT3O" ≈ "BSIT3A". */
export function editDistance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const NOT_SECTIONS = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun|alas|at|on|by|and|the)$/i;

export interface SectionResolution {
  ids: string[];
  guesses: { said: string; sectionId: string }[]; // close but not exact → confirm
  unknown: string[];
  all: boolean;
}

/** Sections mentioned in text: "all my sections", exact names/codes ("BSIT 3A", "QCU3A7"), subjects, or near-misses. */
export function resolveSections(text: string, sections: OwnSection[]): SectionResolution {
  const lower = text.toLowerCase();
  if (/\b(all (of )?(my )?sections|every section|lahat ng (aking |mga )?(section|seksyon)s?|lahat ng klase)\b/.test(lower)) {
    return { ids: sections.map((s) => s.id), guesses: [], unknown: [], all: true };
  }
  const ids = new Set<string>();
  const guesses: SectionResolution["guesses"] = [];
  const unknown: string[] = [];
  for (const s of sections) if (s.subject.length >= 4 && lower.includes(s.subject.toLowerCase())) ids.add(s.id);
  const seen = new Set<string>();
  // Section-shaped text ("BSIT 3A", "sbit-3O", "bscs2b") or a 6-character invite code ("QCU3A7").
  for (const m of text.matchAll(/\b([A-Za-z]{2,5})[\s-]?(\d[A-Za-z])\b|\b([A-Za-z0-9]{6})\b/g)) {
    const key = normKey(m[0]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (m[3]) {
      // bare 6-char word: only an exact invite code counts (so "friday" or "quiz12" never match)
      const byCode = /\d/.test(key) && /[A-Z]/.test(key) ? sections.find((s) => s.code === key) : undefined;
      if (byCode) ids.add(byCode.id);
      continue;
    }
    if (NOT_SECTIONS.test(m[1])) continue;
    const exact = sections.find((s) => normKey(s.name) === key);
    if (exact) { ids.add(exact.id); continue; }
    let best: { s: OwnSection; d: number } | null = null;
    for (const s of sections) {
      const d = editDistance(key, normKey(s.name));
      if (!best || d < best.d) best = { s, d };
    }
    if (best && best.d <= (key.length >= 5 ? 2 : 1)) {
      if (!ids.has(best.s.id) && !guesses.some((g) => g.sectionId === best.s.id)) guesses.push({ said: m[0], sectionId: best.s.id });
    } else {
      unknown.push(m[0]);
    }
  }
  return { ids: [...ids], guesses, unknown, all: false };
}

// ---------- professor: post a deadline ----------

export interface PostDraft {
  sectionIds: string[];
  guesses: { said: string; sectionId: string }[];
  unknown: string[];
  title: string;
  kind: DeadlineKind;
  day?: number;
  clock?: { start: number; end?: number };
  notes?: string;
}

const KIND_RE: [RegExp, DeadlineKind][] = [
  [/\b(exam|long test|midterms?|finals?|prelims?|pagsusulit)\b/, "exam"],
  [/\b(quiz|quizzes)\b/, "quiz"],
  [/\b(project|capstone defense)\b/, "project"],
  [/\b(assignment|activity|homework|takdang[- ]aralin|deadline|requirement|submission)\b/, "assignment"],
];

export function isPostRequest(lower: string) {
  const kind = KIND_RE.some(([re]) => re.test(lower));
  const verb = /\b(post|i-?post|mag-?post|announce|give|set|schedule|add)\b/.test(lower) || /\bupcoming\b/.test(lower);
  return kind && verb && !/\b(remove|delete|tanggal|alisin|replace|palitan|what|which|ano)\b/.test(lower);
}

export function parsePostRequest(text: string, sections: OwnSection[], now = Date.now()): PostDraft {
  const lower = text.toLowerCase().replace(/[–—]/g, "-");
  const kind = KIND_RE.find(([re]) => re.test(lower))?.[1] ?? "assignment";
  const res = resolveSections(text, sections);

  // Title: quoted text, or "about/on/titled …", otherwise just the kind ("Quiz").
  const quoted = text.match(/["“']([^"”']{2,80})["”']/)?.[1];
  const about = text.match(/\b(?:about|titled|called|tungkol sa|re:)\s+([^,.;]+)/i)?.[1];
  let title = quoted ?? (about ? cleanEventTitle(about.replace(/\b(to|for|sa)\b.*$/i, "")) : "");
  if (!title) title = kindLabel(kind);

  // Notes: extra clauses after a comma/semicolon/dash that aren't about sections, dates or times.
  const segments = text.split(/[,;]|\s[-–—]\s|\bnotes?:\s*/i).map((x) => x.trim()).filter(Boolean);
  const noteParts = segments.slice(1).filter((seg) => {
    const l = seg.toLowerCase();
    return !resolveSections(seg, sections).ids.length && !resolveSections(seg, sections).guesses.length && parseDay(l, now) === undefined && !parseClock(l) && !KIND_RE.some(([re]) => re.test(l));
  });
  const tell = text.match(/\b(?:tell them(?: to)?|remind them(?: to)?|sabihin(?: mo)?(?: na)?|paalala:?)\s+(.+)$/i)?.[1];
  const notes = [...noteParts, ...(tell && !noteParts.some((n) => n.includes(tell)) ? [tell] : [])].map((n) => cap(n.replace(/[.!]+$/, ""))).join(". ") || undefined;

  return { sectionIds: res.ids, guesses: res.guesses, unknown: res.unknown, title, kind, day: parseDay(lower, now), clock: parseClock(lower) ?? undefined, notes };
}

// ---------- offline remove / replace ----------

export const REMOVE_RE = /^\s*(?:pa-?|paki-?)?(?:remove|delete|cancel|drop|tanggalin|tanggal|alisin|burahin|i-?delete|i-?remove|i-?cancel)\b\s*(?:mo\s+|na\s+|nga\s+)?(.+)$/i;
export const REPLACE_RE = /^\s*(?:pa-?|paki-?)?(?:replace|swap|change|move|resched(?:ule)?|palitan|ipalit|ilipat|i-?move|i-?resched(?:ule)?)\b\s*(?:mo\s+|nga\s+)?(?:yung\s+|ang\s+)?(.+?)\s+(?:with|ng|to|into|for|sa)\s+(.+)$/i;

export interface NewItem {
  title?: string;
  type?: TaskType;
  start?: string; // local; for tasks this is the deadline
  end?: string;
  estHours?: number;
  notes?: string;
  taskId?: string; // sessions: switch to another task
  kind?: DeadlineKind;
}

const toLocal = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * Turn "a gala 6–11pm" / "Data Structures review" / "4pm" into a patch for the target item.
 * Missing day = the target's day; missing time = the target's time; length is kept unless a range is given.
 */
export function parseReplacement(text: string, target: Item, tasks: Task[], prefs: Prefs, now = Date.now()): { patch: NewItem } | { error: string } | { choose: Task[] } {
  void prefs;
  const lower = text.toLowerCase().replace(/[–—]/g, "-");
  const day = parseDay(lower, now) ?? dayStart(target.start);
  const clock = parseClock(lower);
  const startOfTarget = new Date(target.start);
  const targetHour = startOfTarget.getHours() + startOfTarget.getMinutes() / 60;
  const length = (target.end ?? target.start) - target.start;
  const at = (h: number) => day + Math.round(h * 60) * 60_000;
  const timeChanged = clock !== null || parseDay(lower, now) !== undefined;
  const start = clock ? at(clock.start) : at(targetHour);
  const end = clock?.end !== undefined ? at(clock.end) : start + length;
  const newTitle = cleanEventTitle(text);
  const onlyTime = !tokens(newTitle).length;

  if (target.ref.kind === "session") {
    const patch: NewItem = {};
    if (!onlyTime) {
      const found = matchTask(newTitle, tasks);
      if (!found.length) return { error: `I couldn’t find an open task called “${newTitle}”. Add it as a task first, or name another task.` };
      if (found.length > 1) return { choose: found };
      patch.taskId = found[0].id;
      patch.title = found[0].title;
    }
    if (timeChanged) Object.assign(patch, { start: toLocal(start), end: toLocal(end) });
    return Object.keys(patch).length ? { patch } : { error: "What should it be replaced with?" };
  }

  const patch: NewItem = {};
  if (!onlyTime) {
    patch.title = newTitle;
    if (target.ref.kind === "commitment") patch.type = eventTypeFor(lower);
    if (target.ref.kind === "section_deadline") patch.kind = KIND_RE.find(([re]) => re.test(lower))?.[1];
  }
  if (timeChanged) {
    patch.start = toLocal(start);
    if (target.ref.kind === "commitment" || target.end !== undefined || clock?.end !== undefined) patch.end = toLocal(end);
  }
  return Object.keys(patch).length ? { patch } : { error: "What should it be replaced with?" };
}

export { toLocal };
