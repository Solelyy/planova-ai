import type { EventInput } from "@fullcalendar/core";
import type { Plan, PostedDeadline, Prefs, Task, TaskType } from "../types";
import { toLocalInput } from "./store";
import { dayBreakdown, dayStart, fixedInterval, fmtClock, isFixed, ms } from "./scheduler";

export type Category = "academic" | "personal" | "busy" | "done" | "overload" | "deadline";

export const CATEGORIES: Record<Category, { label: string; bg: string; border: string; text: string }> = {
  academic: { label: "Academic", bg: "#EAF1FF", border: "#2563EB", text: "#1749B3" },
  personal: { label: "Personal", bg: "#F2EDFF", border: "#8B5CF6", text: "#6032BC" },
  busy: { label: "Busy", bg: "#EEF1F5", border: "#94A3B8", text: "#475467" },
  done: { label: "Completed", bg: "#E7F8F2", border: "#10B981", text: "#07825B" },
  overload: { label: "Overload", bg: "#FECACA", border: "#EF4444", text: "#B42318" },
  deadline: { label: "Class deadline", bg: "#FFF6DE", border: "#F59E0B", text: "#8A5A00" },
};

const PERSONAL_TYPES: TaskType[] = ["Personal", "Event"];

export type EventKind = "session" | "deadline" | "commitment" | "classDeadline" | "overload";

export interface EventMeta {
  kind: EventKind;
  category: Category;
  taskId?: string;
  blockId?: string;
  deadlineId?: string;
  where?: string;
  reason?: string;
  notes?: string;
  missed?: boolean;
}

export interface ClassDeadlineItem {
  deadline: PostedDeadline;
  where: string;
}

const dateOnly = (local: string) => local.slice(0, 10);

function styled(category: Category, extra: Partial<EventInput> = {}): Partial<EventInput> {
  const c = CATEGORIES[category];
  return { backgroundColor: c.bg, borderColor: c.border, textColor: c.text, classNames: [`ev-${category}`], ...extra };
}

/**
 * Everything on the calendar, derived from store data:
 * approved plan sessions (draggable), task deadlines, fixed commitments,
 * posted class deadlines and red background on overloaded days.
 */
export function buildEvents(input: { tasks: Task[]; plan: Plan | null; prefs: Prefs; classDeadlines: ClassDeadlineItem[]; now?: number }): EventInput[] {
  const { tasks, plan, prefs, classDeadlines } = input;
  const now = input.now ?? Date.now();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const events: EventInput[] = [];

  for (const b of plan?.blocks ?? []) {
    const task = byId.get(b.taskId);
    if (!task) continue;
    const done = Boolean(b.done) || task.progress >= 100;
    const missed = !done && ms(b.end) <= now;
    const category: Category = done ? "done" : PERSONAL_TYPES.includes(task.type) ? "personal" : "academic";
    events.push({
      id: `session-${b.id}`,
      title: b.title,
      start: b.start,
      end: b.end,
      ...styled(category, { startEditable: !done && ms(b.start) > now, durationEditable: false, classNames: [`ev-${category}`, "ev-session", ...(missed ? ["ev-missed"] : [])] }),
      extendedProps: { kind: "session", category, taskId: task.id, blockId: b.id, reason: b.reason, missed } satisfies EventMeta,
    });
  }

  for (const t of tasks) {
    if (isFixed(t)) {
      const iv = fixedInterval(t);
      const category: Category = PERSONAL_TYPES.includes(t.type) ? "personal" : "busy";
      events.push({
        id: `commitment-${t.id}`,
        title: t.title,
        start: t.deadline,
        end: toLocalInput(new Date(iv.end)),
        ...styled(category, { editable: false, classNames: [`ev-${category}`, "ev-commitment"] }),
        extendedProps: { kind: "commitment", category, taskId: t.id, notes: t.notes } satisfies EventMeta,
      });
      continue;
    }
    if (t.sourceStatus === "removed") continue; // the professor removed this class deadline
    const done = t.progress >= 100;
    const category: Category = done ? "done" : t.type === "Class deadline" ? "deadline" : PERSONAL_TYPES.includes(t.type) ? "personal" : "academic";
    events.push({
      id: `deadline-${t.id}`,
      title: `Due ${fmtClock(ms(t.deadline))} · ${t.title}`,
      start: dateOnly(t.deadline),
      allDay: true,
      ...styled(category, { editable: false, classNames: [`ev-${category}`, "ev-due"] }),
      extendedProps: { kind: "deadline", category, taskId: t.id, notes: t.notes } satisfies EventMeta,
    });
  }

  for (const { deadline: d, where } of classDeadlines) {
    events.push({
      id: `class-${d.id}`,
      title: `${d.kind ? `${d.kind[0].toUpperCase()}${d.kind.slice(1)}: ` : ""}${d.title} · ${where}`,
      start: dateOnly(d.due),
      allDay: true,
      ...styled("deadline", { editable: false, classNames: ["ev-deadline", "ev-due"] }),
      extendedProps: { kind: "classDeadline", category: "deadline", deadlineId: d.id, where, notes: d.notes } satisfies EventMeta,
    });
  }

  // Overloaded days (planned sessions + commitments beyond that day's capacity) over the next 2 weeks.
  const sessions = (plan?.blocks ?? []).filter((b) => !b.done && byId.has(b.taskId));
  const base = new Date(dayStart(now));
  for (let i = 0; i < 14; i++) {
    const day = new Date(base);
    day.setDate(base.getDate() + i);
    const bd = dayBreakdown(day.getTime(), sessions, tasks, prefs, now);
    if (bd.loadPct > 100 && bd.sessionHours + bd.commitmentHours > 0) {
      events.push({
        id: `overload-${i}`,
        start: toLocalInput(day).slice(0, 10),
        allDay: true,
        display: "background",
        backgroundColor: CATEGORIES.overload.bg,
        classNames: ["ev-overload"],
        extendedProps: { kind: "overload", category: "overload" } satisfies EventMeta,
      });
    }
  }

  return events;
}
