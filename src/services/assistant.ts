import { TASK_TYPES, type DeadlineKind, type Plan, type PlanBlock, type PostedDeadline, type Prefs, type Priority, type Task, type TaskType, type User } from "../types";
import {
  addTask, deadlineExternalId, deletePostedDeadline, deleteTask, DEFAULT_PREFS, getState, postDeadline, recordChange, savePlan, toLocalInput,
  rosterInsights, updatePostedDeadline, updateTask, yearBucket, YEAR_NOT_SET, type RosterInsights, type UndoRecord,
} from "./store";
import {
  catalog, describeDeadline, describeSession, describeTask, isPostRequest, kindLabel, matchItems, parsePostRequest, parseReplacement,
  REMOVE_RE, REPLACE_RE, resolveSections, type Item, type ItemRef, type NewItem, type OwnSection, type PostDraft,
} from "./assistantItems";
import {
  checkFit, computeWorkload, dayBreakdown, dayStart, detectConflicts, FIXED_TYPES, fixedCommitments, fmtClock, fmtDay, fmtHours,
  fmtRange, generateRulePlan, isFixed, isOpen, missedBlocks, ms, parseCommitment, parseDay, parseEvent, remainingHours,
  parseClock, rescheduleBlocks, validateBlocks, type SessionMove,
} from "./scheduler";
import { assistantChat, QuotaError, type RawAction } from "./ai";
import { getGeminiStatus, modelChain } from "./geminiModels";

/**
 * Planning assistant: turns a message into a reply + optional proposed actions.
 * Actions are only ever *simulated* here; `applyProposal` is the single place
 * that writes, and it's only called from the Apply button.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type Action =
  | { type: "add_commitment"; title: string; commitmentType: TaskType; start: string; end: string }
  | { type: "add_task"; title: string; taskType: TaskType; deadline: string; estHours: number; priority: Priority }
  | { type: "update_task"; taskId: string; changes: Partial<Pick<Task, "deadline" | "estHours" | "priority" | "progress">> }
  | { type: "move_session"; blockId: string; start: string }
  | { type: "replan" }
  | { type: "post_section_deadline"; sectionIds: string[]; title: string; kind: DeadlineKind; start: string; end?: string; notes?: string }
  | { type: "delete_item"; target: ItemRef }
  | { type: "replace_item"; target: ItemRef; newItem: NewItem };

/** Old → new rows for the preview card (null = nothing on that side). */
export interface Diff {
  label: string;
  before: string | null;
  after: string | null;
}

export interface Proposal {
  actions: Action[];
  headline: string;
  lines: string[];
  moves: SessionMove[];
  loadBefore: number;
  loadAfter: number;
  statusAfter: string;
  newConflicts: string[];
  resolvedConflicts: string[];
  errors: string[];
  planAfter: PlanBlock[] | null;
  planSummary: string;
  diffs: Diff[];
  audience: string[]; // who else sees the change (section deadlines)
  signature: string;
}

export interface Snapshot {
  user: User | null;
  tasks: Task[];
  prefs: Prefs;
  plan: Plan | null;
  sections: OwnSection[]; // professor's own sections (empty for students)
  deadlines: PostedDeadline[]; // deadlines posted to those sections
  linked: Record<string, number>; // deadline id → students who added it to their plan
  roster: RosterInsights | null; // professor only: counts + names/years from accepted memberships
  now: number;
}

export function snapshot(): Snapshot {
  const s = getState();
  const id = s.sessionUserId ?? "";
  const user = s.users.find((u) => u.id === id) ?? null;
  const own = user?.role === "Professor" ? s.sections.filter((x) => x.ownerId === id) : [];
  const sections: OwnSection[] = own.map((x) => ({
    id: x.id, name: x.name, subject: x.subject, code: x.code,
    studentIds: s.memberships.filter((m) => m.sectionId === x.id && m.status === "accepted").map((m) => m.studentId),
  }));
  const deadlines = s.postedDeadlines.filter((d) => own.some((x) => x.id === d.sectionId));
  const linked = Object.fromEntries(deadlines.map((d) => [d.id, s.tasks.filter((t) => t.externalId === deadlineExternalId(d.id) && t.sourceStatus !== "removed").length]));
  return { user, tasks: s.tasks.filter((t) => t.ownerId === id), prefs: { ...DEFAULT_PREFS, ...(s.prefs[id] ?? {}) }, plan: s.plans[id] ?? null, sections, deadlines, linked, roster: user?.role === "Professor" ? rosterInsights(s, id) : null, now: Date.now() };
}

const catalogFor = (snap: Snapshot) => catalog({ tasks: snap.tasks, blocks: futureBlocks(snap.plan, snap.now), deadlines: snap.deadlines, sections: snap.sections, now: snap.now });

/** The concrete field changes a replacement makes to a task or fixed commitment. */
function taskPatch(t: Task, p: NewItem): Partial<Task> {
  const out: Partial<Task> = {};
  if (p.title) out.title = p.title;
  if (p.type && isFixed(t) === FIXED_TYPES.includes(p.type)) out.type = p.type; // stay a commitment / stay a task
  if (p.start) out.deadline = p.start;
  const start = out.deadline ?? t.deadline;
  if (isFixed(t) && p.end) out.estHours = Math.round(hoursBetween(start, p.end) * 100) / 100;
  else if (p.estHours) out.estHours = p.estHours;
  if (p.notes !== undefined) out.notes = p.notes;
  return out;
}

function deadlinePatch(d: PostedDeadline, p: NewItem): Partial<PostedDeadline> {
  const out: Partial<PostedDeadline> = {};
  if (p.title) out.title = p.title;
  if (p.kind) out.kind = p.kind;
  if (p.start) {
    out.due = p.start;
    out.endsAt = p.end ?? (d.endsAt ? toLocalInput(new Date(ms(p.start) + ms(d.endsAt) - ms(d.due))) : undefined);
  } else if (p.end) out.endsAt = p.end;
  if (p.notes !== undefined) out.notes = p.notes;
  return out;
}

// ---------- helpers ----------

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const hoursBetween = (a: string, b: string) => (ms(b) - ms(a)) / HOUR;
const when = (start: string, end?: string) => `${cap(fmtDay(ms(start)))} ${end ? fmtRange(ms(start), ms(end)) : fmtClock(ms(start))}`;
const futureBlocks = (plan: Plan | null, now: number) => (plan ? plan.blocks.filter((b) => !b.done && ms(b.end) > now) : []);
const overlaps = (a: { start: number; end: number }, b: PlanBlock) => Math.min(a.end, ms(b.end)) > Math.max(a.start, ms(b.start));
const commitmentNoun = (t: TaskType) => (t === "Event" ? "event" : t === "Class session" ? "class" : t.toLowerCase());

const hypothetical = (id: string, title: string, type: TaskType, deadline: string, estHours: number, priority: Priority = "Medium"): Task => ({
  id, ownerId: "", title, type, deadline, estHours, priority, progress: 0, createdAt: "", updatedAt: "",
});

/** Approved future sessions, or a rule-based suggestion when nothing is approved yet. */
function planForAnswers(snap: Snapshot) {
  if (snap.plan) return { blocks: futureBlocks(snap.plan, snap.now), suggested: false, summary: snap.plan.summary };
  const draft = generateRulePlan(snap.tasks, snap.prefs, snap.now);
  return { blocks: draft.blocks, suggested: true, summary: draft.summary };
}

// ---------- simulation ----------

export function simulate(actions: Action[], snap: Snapshot): Proposal {
  const { prefs, plan, now } = snap;
  const tasks = snap.tasks.map((t) => ({ ...t }));
  const blocks = futureBlocks(plan, now).map((b) => ({ ...b }));
  const lines: string[] = [];
  const errors: string[] = [];
  const movedIds = new Set<string>();
  const diffs: Diff[] = [];
  const audience: string[] = [];
  let replan = false;
  let planChanged = false;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

  actions.forEach((a, i) => {
    if (a.type === "add_commitment") {
      if (!(ms(a.end) > ms(a.start))) errors.push(`${a.title}: the end time must be after the start.`);
      else if (ms(a.end) <= now) errors.push(`${a.title} is already in the past.`);
      tasks.push(hypothetical(`new-${i}`, a.title, a.commitmentType, a.start, hoursBetween(a.start, a.end)));
      lines.push(`Add ${commitmentNoun(a.commitmentType)}: ${a.title} · ${when(a.start, a.end)}`);
    } else if (a.type === "add_task") {
      tasks.push(hypothetical(`new-${i}`, a.title, a.taskType, a.deadline, a.estHours, a.priority));
      lines.push(`Add task: ${a.title} · ${fmtHours(a.estHours)} · due ${fmtDay(ms(a.deadline), now)} ${fmtClock(ms(a.deadline))}`);
    } else if (a.type === "update_task") {
      const t = tasks.find((x) => x.id === a.taskId);
      if (!t) return errors.push("That task no longer exists.");
      const parts: string[] = [];
      if (a.changes.deadline) parts.push(`${isFixed(t) ? "start" : "deadline"} → ${when(a.changes.deadline)}`);
      if (a.changes.estHours !== undefined) parts.push(`${isFixed(t) ? "duration" : "estimate"} ${fmtHours(t.estHours)} → ${fmtHours(a.changes.estHours)}`);
      if (a.changes.priority) parts.push(`priority ${t.priority} → ${a.changes.priority}`);
      if (a.changes.progress !== undefined) parts.push(`progress ${t.progress}% → ${a.changes.progress}%`);
      Object.assign(t, a.changes);
      lines.push(`Update ${t.title}: ${parts.join(", ")}`);
    } else if (a.type === "move_session") {
      const b = blocks.find((x) => x.id === a.blockId);
      if (!b) return errors.push("That session is no longer in your plan.");
      const len = ms(b.end) - ms(b.start);
      const old = { start: b.start, end: b.end };
      b.start = a.start;
      b.end = toLocalInput(new Date(ms(a.start) + len));
      b.reason = "Moved at your request";
      movedIds.add(b.id);
      lines.push(`Move ${b.title}: ${when(old.start, old.end)} → ${when(b.start, b.end)}`);
    } else if (a.type === "post_section_deadline") {
      if (snap.user?.role !== "Professor") return errors.push("Only professors can post section deadlines.");
      const secs = a.sectionIds.map((id) => snap.sections.find((x) => x.id === id));
      if (!a.sectionIds.length || secs.some((x) => !x)) errors.push("A section in this request no longer exists or isn’t yours.");
      if (ms(a.start) <= now) errors.push(`${when(a.start)} has already passed — pick another date or time.`);
      if (a.end && ms(a.end) <= ms(a.start)) errors.push("The end time must be after the start time.");
      const found = secs.filter(Boolean);
      diffs.push({ label: `Post ${kindLabel(a.kind).toLowerCase()}`, before: null, after: `${kindLabel(a.kind)}: ${a.title} · ${found.map((x) => x.name).join(", ")} · ${when(a.start, a.end)}` });
      if (a.notes) lines.push(`Notes for students: “${a.notes}”`);
      const students = new Set(found.flatMap((x) => x.studentIds)).size;
      audience.push(`${plural(students, "accepted student")} will see it in My Classes${found.length > 1 ? ` (${found.length} sections)` : ""}.`);
    } else if (a.type === "delete_item" || a.type === "replace_item") {
      const r = a.target;
      if (r.kind === "section_deadline" && snap.user?.role !== "Professor") return errors.push("Only professors can change section deadlines.");
      if (r.kind === "task" || r.kind === "commitment") {
        const idx = tasks.findIndex((t) => t.id === r.id);
        if (idx < 0) return errors.push("That item no longer exists.");
        const t = tasks[idx];
        const beforeLabel = describeTask(t, now);
        if (a.type === "delete_item") {
          tasks.splice(idx, 1);
          for (let k = blocks.length - 1; k >= 0; k--) if (blocks[k].taskId === t.id) { blocks.splice(k, 1); planChanged = true; }
          diffs.push({ label: "Remove", before: beforeLabel, after: null });
        } else {
          Object.assign(t, taskPatch(t, a.newItem));
          if (!(t.estHours > 0)) errors.push("The new end time must be after the start time.");
          else if (isFixed(t) ? ms(t.deadline) + t.estHours * HOUR <= now : ms(t.deadline) <= now) errors.push("The new time has already passed — pick another.");
          for (const b of blocks) if (b.taskId === t.id && b.title !== t.title) { b.title = t.title; planChanged = true; }
          diffs.push({ label: "Replace", before: beforeLabel, after: describeTask(t, now) });
        }
      } else if (r.kind === "session") {
        const idx = blocks.findIndex((b) => b.id === r.id);
        if (idx < 0) return errors.push("That session is no longer in your plan.");
        const b = blocks[idx];
        const beforeLabel = describeSession(b, now);
        if (a.type === "delete_item") {
          blocks.splice(idx, 1);
          planChanged = true;
          diffs.push({ label: "Remove", before: beforeLabel, after: null });
        } else {
          const p = a.newItem;
          if (p.taskId) {
            const next = tasks.find((t) => t.id === p.taskId && !isFixed(t));
            if (!next) return errors.push("The replacement task no longer exists.");
            b.taskId = next.id;
            b.title = next.title;
          }
          if (p.start) {
            const len = ms(b.end) - ms(b.start);
            b.start = p.start;
            b.end = p.end ?? toLocalInput(new Date(ms(p.start) + len));
          }
          b.reason = "Changed at your request";
          movedIds.add(b.id);
          planChanged = true;
          diffs.push({ label: "Replace", before: beforeLabel, after: describeSession(b, now) });
        }
      } else {
        const d = snap.deadlines.find((x) => x.id === r.id);
        if (!d) return errors.push("That deadline isn’t in one of your sections anymore.");
        const students = snap.sections.find((x) => x.id === d.sectionId)?.studentIds.length ?? 0;
        const inPlans = snap.linked[d.id] ?? 0;
        if (a.type === "delete_item") {
          diffs.push({ label: "Remove", before: describeDeadline(d, snap.sections, now), after: null });
          audience.push(`${plural(students, "student")} will no longer see it.${inPlans ? ` ${plural(inPlans, "student")} added it to their plan — that task will be marked “Removed by professor”, not deleted.` : ""}`);
        } else {
          const next = { ...d, ...deadlinePatch(d, a.newItem) };
          if (ms(next.due) <= now) errors.push("The new date/time has already passed — pick another.");
          diffs.push({ label: "Replace", before: describeDeadline(d, snap.sections, now), after: describeDeadline(next, snap.sections, now) });
          audience.push(`${plural(students, "student")} will see the update.${inPlans ? ` ${plural(inPlans, "student")}’ planned task${inPlans === 1 ? "" : "s"} will update too.` : ""}`);
        }
      }
    } else {
      replan = true;
    }
  });

  let moves: SessionMove[] = [];
  let planAfter: PlanBlock[] | null = null;
  let planSummary = plan?.summary ?? "";

  if (replan) {
    const draft = generateRulePlan(tasks, prefs, now);
    planAfter = draft.blocks;
    planSummary = draft.summary;
    const total = draft.blocks.reduce((s, b) => s + hoursBetween(b.start, b.end), 0);
    const short = draft.unscheduled.reduce((s, u) => s + u.hours, 0);
    lines.push(`Rebuild your plan from now: ${draft.blocks.length} session${draft.blocks.length === 1 ? "" : "s"}, ${fmtHours(total)}${short ? ` — ${fmtHours(short)} still doesn't fit` : " — everything fits"}`);
  } else if (plan) {
    const fixed = fixedCommitments(tasks);
    const clashes = blocks.filter((b) => !movedIds.has(b.id) && fixed.some((c) => overlaps(c, b)));
    if (clashes.length) {
      const kept = blocks.filter((b) => !clashes.includes(b));
      const r = rescheduleBlocks(clashes, kept, tasks, prefs, now);
      moves = r.moves;
      planAfter = [...kept, ...r.placed];
    } else if (movedIds.size || planChanged) {
      planAfter = blocks;
    }
    if (planAfter) {
      const touched = new Set([...movedIds, ...moves.map((m) => m.blockId)]);
      const issues = validateBlocks(planAfter, tasks, prefs, now);
      planAfter.forEach((b) => {
        const issue = issues[b.id];
        if (issue?.level === "error" && touched.has(b.id)) errors.push(`${b.title}: ${issue.message.toLowerCase()}.`);
        else if (issue?.level === "warning" && touched.has(b.id)) lines.push(`Heads-up: ${b.title} — ${issue.message.toLowerCase()}`);
      });
    }
  }

  const wlBefore = computeWorkload(snap.tasks, prefs, now);
  const wlAfter = computeWorkload(tasks, prefs, now);
  const before = detectConflicts(snap.tasks, prefs, now, futureBlocks(plan, now));
  const after = detectConflicts(tasks, prefs, now, planAfter ?? blocks);
  const added = after.filter((c) => !before.some((b) => b.id === c.id));
  const newConflicts = added.map((c) => `${c.title} — ${c.detail}`);
  const resolvedConflicts = before.filter((c) => !after.some((a) => a.id === c.id)).map((c) => c.title);

  const first = actions[0];
  let headline =
    first.type === "add_commitment" ? `Protect ${first.title}, ${when(first.start, first.end)}`
    : first.type === "add_task" ? `Add “${first.title}” to your tasks`
    : first.type === "update_task" ? `Update ${tasks.find((t) => t.id === first.taskId)?.title ?? "task"}`
    : first.type === "move_session" ? `Move ${blocks.find((b) => b.id === first.blockId)?.title ?? "session"}`
    : first.type === "post_section_deadline" ? `Post ${kindLabel(first.kind).toLowerCase()} “${first.title}”`
    : first.type === "delete_item" ? `Remove ${diffs[0]?.before?.split(" · ")[0] ?? "item"}`
    : first.type === "replace_item" ? `${first.newItem.title || first.newItem.taskId ? "Replace" : "Reschedule"} ${diffs[0]?.before?.split(" · ")[0] ?? "item"}`
    : "Replan unfinished tasks";
  if (actions.length > 1) headline += ` (+${actions.length - 1} more)`;

  return {
    actions, headline, lines, moves, planAfter, planSummary, errors, newConflicts, resolvedConflicts, diffs, audience,
    loadBefore: Math.round(wlBefore.loadPct),
    loadAfter: Math.round(wlAfter.loadPct),
    statusAfter: wlAfter.status,
    signature: JSON.stringify({ m: moves.map((m) => [m.blockId, m.to?.start]), p: planAfter?.map((b) => [b.taskId, b.start, b.end]), e: errors, c: added.map((c) => c.id), d: diffs.map((x) => [x.before, x.after]) }),
  };
}

/**
 * The only write path. Re-simulates against current data first; if anything
 * changed since the preview was shown, returns the updated preview instead of writing.
 */
export function applyProposal(p: Proposal): { ok: true; undo: UndoRecord } | { ok: false; updated: Proposal } {
  const snap = snapshot();
  const fresh = simulate(p.actions, snap); // re-checks ownership, existence and times against current data
  if (fresh.signature !== p.signature || fresh.errors.length) return { ok: false, updated: fresh };
  const undo = recordChange(() => applyActions(p, fresh, snap));
  return { ok: true, undo };
}

function applyActions(p: Proposal, fresh: Proposal, snap: Snapshot) {
  const ids = new Map<string, string>();
  p.actions.forEach((a, i) => {
    if (a.type === "add_commitment") {
      const t = addTask({ title: a.title, type: a.commitmentType, deadline: a.start, estHours: Math.round(hoursBetween(a.start, a.end) * 100) / 100, priority: "Medium", progress: 0 });
      if (t) ids.set(`new-${i}`, t.id);
    } else if (a.type === "add_task") {
      const t = addTask({ title: a.title, type: a.taskType, deadline: a.deadline, estHours: a.estHours, priority: a.priority, progress: 0 });
      if (t) ids.set(`new-${i}`, t.id);
    } else if (a.type === "update_task") {
      updateTask(a.taskId, a.changes);
    } else if (a.type === "post_section_deadline") {
      a.sectionIds.forEach((sectionId) => postDeadline(sectionId, a.title, a.start, a.notes ?? "", { kind: a.kind, endsAt: a.end }));
    } else if (a.type === "delete_item") {
      if (a.target.kind === "task" || a.target.kind === "commitment") deleteTask(a.target.id);
      else if (a.target.kind === "section_deadline") deletePostedDeadline(a.target.id);
      // sessions: handled by saving planAfter below
    } else if (a.type === "replace_item") {
      if (a.target.kind === "task" || a.target.kind === "commitment") {
        const t = snap.tasks.find((x) => x.id === a.target.id);
        if (t) updateTask(t.id, taskPatch(t, a.newItem));
      } else if (a.target.kind === "section_deadline") {
        const d = snap.deadlines.find((x) => x.id === a.target.id);
        if (d) updatePostedDeadline(d.id, deadlinePatch(d, a.newItem));
      }
    }
  });
  if (fresh.planAfter) {
    const blocks = fresh.planAfter.map((b) => ({ ...b, taskId: ids.get(b.taskId) ?? b.taskId }));
    savePlan(blocks, snap.plan?.source ?? "rules", fresh.planSummary || snap.plan?.summary || "");
  }
}

// ---------- validation of AI actions ----------

const LOCAL_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const localDT = (v: unknown) => (typeof v === "string" && LOCAL_DT.test(v) && !Number.isNaN(ms(v.slice(0, 16))) ? v.slice(0, 16) : null);
const PRIORITIES: Priority[] = ["High", "Medium", "Low"];

const KINDS: DeadlineKind[] = ["exam", "quiz", "assignment", "project"];

export function normalizeActions(raw: RawAction[], snap: Snapshot): { actions: Action[]; dropped: number } {
  const actions: Action[] = [];
  const blocks = futureBlocks(snap.plan, snap.now);
  const items = catalogFor(snap);
  for (const a of raw) {
    const title = typeof a.title === "string" ? a.title.trim().slice(0, 80) : "";
    if (a.type === "add_commitment") {
      const start = localDT(a.start);
      const end = localDT(a.end);
      if (!title || !start || !end || ms(end) <= ms(start)) continue;
      const commitmentType = FIXED_TYPES.includes(a.commitmentType as TaskType) ? (a.commitmentType as TaskType) : "Event";
      actions.push({ type: "add_commitment", title, commitmentType, start, end });
    } else if (a.type === "add_task") {
      const deadline = localDT(a.deadline);
      const est = Number(a.estHours);
      if (!title || !deadline || !(est > 0 && est <= 200)) continue;
      const tt = TASK_TYPES.includes(a.taskType as TaskType) && !FIXED_TYPES.includes(a.taskType as TaskType) ? (a.taskType as TaskType) : "Assignment";
      actions.push({ type: "add_task", title, taskType: tt, deadline, estHours: Math.round(est * 4) / 4, priority: PRIORITIES.includes(a.priority as Priority) ? (a.priority as Priority) : "Medium" });
    } else if (a.type === "update_task") {
      if (!snap.tasks.some((t) => t.id === a.taskId)) continue;
      const changes: Partial<Pick<Task, "deadline" | "estHours" | "priority" | "progress">> = {};
      const d = localDT(a.deadline);
      if (d) changes.deadline = d;
      if (typeof a.estHours === "number" && a.estHours > 0 && a.estHours <= 200) changes.estHours = a.estHours;
      if (PRIORITIES.includes(a.priority as Priority)) changes.priority = a.priority as Priority;
      if (typeof a.progress === "number" && a.progress >= 0 && a.progress <= 100) changes.progress = Math.round(a.progress);
      if (Object.keys(changes).length) actions.push({ type: "update_task", taskId: a.taskId, changes });
    } else if (a.type === "move_session") {
      const start = localDT(a.start);
      if (start && blocks.some((b) => b.id === a.blockId)) actions.push({ type: "move_session", blockId: a.blockId, start });
    } else if (a.type === "replan" && !actions.some((x) => x.type === "replan")) {
      actions.push({ type: "replan" });
    } else if (a.type === "post_section_deadline") {
      if (snap.user?.role !== "Professor") continue; // students never get this action
      const ids = [...new Set((Array.isArray(a.sectionIds) ? a.sectionIds : []).filter((id) => snap.sections.some((x) => x.id === id)))];
      const start = localDT(a.start);
      const end = localDT(a.end);
      const kind = KINDS.includes(a.deadlineKind as DeadlineKind) ? (a.deadlineKind as DeadlineKind) : "assignment";
      if (!ids.length || !start) continue;
      actions.push({ type: "post_section_deadline", sectionIds: ids, title: title || kindLabel(kind), kind, start, end: end && ms(end) > ms(start) ? end : undefined, notes: typeof a.notes === "string" && a.notes.trim() ? a.notes.trim().slice(0, 300) : undefined });
    } else if (a.type === "delete_item" || a.type === "replace_item") {
      const target = items.find((i) => i.ref.kind === a.targetKind && i.ref.id === a.targetId);
      if (!target) continue; // unknown id, or not this user's item (e.g. another professor's deadline)
      if (a.type === "delete_item") {
        actions.push({ type: "delete_item", target: target.ref });
        continue;
      }
      const newItem: NewItem = {};
      if (title) newItem.title = title;
      const t = a.commitmentType ?? a.taskType;
      if (TASK_TYPES.includes(t as TaskType)) newItem.type = t as TaskType;
      const start = localDT(a.start) ?? localDT(a.deadline);
      const end = localDT(a.end);
      if (start) newItem.start = start;
      if (end) newItem.end = end;
      if (typeof a.estHours === "number" && a.estHours > 0 && a.estHours <= 200) newItem.estHours = a.estHours;
      if (typeof a.notes === "string") newItem.notes = a.notes.trim().slice(0, 300);
      if (a.taskId && snap.tasks.some((x) => x.id === a.taskId && !isFixed(x))) newItem.taskId = a.taskId;
      if (KINDS.includes(a.deadlineKind as DeadlineKind)) newItem.kind = a.deadlineKind as DeadlineKind;
      if (Object.keys(newItem).length) actions.push({ type: "replace_item", target: target.ref, newItem });
    }
  }
  return { actions, dropped: raw.length - actions.length };
}

// ---------- offline rule-based engine ----------

const HELP = `Here’s what I can do, even offline:
• “How’s my week?” — workload vs. available hours
• “Why is Friday so packed?” — what fills a day
• “Can I fit a 3-hour project this week?”
• “Work Saturday 2–8 PM” or “Gala Friday night” — adds a fixed commitment
• “Why is Capstone on Thursday?” — explains plan decisions
• “Replan unfinished tasks”
• “Remove my work shift on Saturday” / “Tanggalin mo yung meeting bukas”
• “Replace my Friday 3pm meeting with a gala 6–11pm”
Add a Gemini key in Settings for free-form requests.`;

const PROF_HELP = `\n\nFor your sections:
• “How many students do I handle?” / “How many 3rd year students?”
• “How many students in BSIT 3A?” / “How many pending requests?”
• “Post a quiz to BSIT 3A on Friday 8am, be ready”
• “What deadlines did I post this week?”`;

const EVENT_WORDS = /\b(work|shift|job|meeting|meet|class|lecture|lab|seminar|gala|party|event|appointment|trip|birthday|wedding|practice|training|church|mass|family|date|dinner|lunch|breakfast|concert|game|rehearsal|outing|errand|check-?up|consult\w*|interview|defense|have|got|going|attend\w*|busy|off)\b/;
const EDIT_WORDS = /^\s*(move|push|extend|delete|remove|cancel|change|rename|mark)\b/;

function findTask(lower: string, tasks: Task[]) {
  let best: Task | null = null;
  let bestScore = 0;
  for (const t of tasks) {
    const words = t.title.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
    const score = words.filter((w) => lower.includes(w)).length;
    if (score > bestScore) [best, bestScore] = [t, score];
  }
  return best;
}

function workloadAnswer(snap: Snapshot) {
  const { tasks, prefs, plan, now } = snap;
  const wl = computeWorkload(tasks, prefs, now);
  const conflicts = detectConflicts(tasks, prefs, now, futureBlocks(plan, now));
  const missed = plan ? missedBlocks(plan.blocks, tasks, now).length : 0;
  let text = `Next 7 days: ${fmtHours(wl.committedHours)} committed of ${fmtHours(wl.capacityHours)} available — ${Math.round(wl.loadPct)}% (${wl.status}).
• Task work due: ${fmtHours(wl.taskHours)}
• Classes & commitments: ${fmtHours(wl.busyHours)}
• ${wl.availableHours >= 0 ? `Free: ${fmtHours(wl.availableHours)}` : `Over by ${fmtHours(-wl.availableHours)}`}`;
  text += conflicts.length ? `\n\n${conflicts.slice(0, 2).map((c) => `⚠ ${c.title}: ${c.detail}`).join("\n")}` : "\n\nNo conflicts — every deadline fits with breaks included.";
  if (missed) text += `\n\nYou have ${missed} missed session${missed === 1 ? "" : "s"}. Say “replan” and I’ll find new times.`;
  return { reply: text, actions: [] as Action[] };
}

function dayAnswer(lower: string, snap: Snapshot) {
  const { tasks, prefs, now } = snap;
  const day = parseDay(lower, now) ?? dayStart(now);
  const rel = fmtDay(day, now);
  const weekday = new Date(day).toLocaleDateString(undefined, { weekday: "long" });
  const label = rel === "today" || rel === "tomorrow" ? `${weekday} (${rel})` : cap(rel);
  const { blocks, suggested } = planForAnswers(snap);
  const bd = dayBreakdown(day, blocks, tasks, prefs, now);
  if (!bd.capacityHours && !bd.sessions.length && !bd.commitments.length) {
    return { reply: `${label} isn’t one of your working days and nothing is scheduled — it’s free.`, actions: [] as Action[] };
  }
  const pct = Math.round(bd.loadPct);
  const byTask = new Map<string, { title: string; hours: number; reason?: string }>();
  bd.sessions.forEach((b) => {
    const e = byTask.get(b.taskId) ?? { title: b.title, hours: 0, reason: b.reason };
    e.hours += hoursBetween(b.start, b.end);
    byTask.set(b.taskId, e);
  });
  const items = [
    ...[...byTask.values()].map((e) => ({ text: `• ${e.title} — ${fmtHours(e.hours)}${e.reason ? ` (${e.reason})` : ""}`, hours: e.hours, title: e.title })),
    ...bd.commitments.map((c) => ({ text: `• ${c.task.title} — ${fmtRange(c.start, c.end)} (fixed ${commitmentNoun(c.task.type)})`, hours: (c.end - c.start) / HOUR, title: c.task.title })),
  ];
  const biggest = [...items].sort((a, b) => b.hours - a.hours)[0];
  const verdict = pct > 95 ? "That’s more than the day can hold" : pct > 75 ? "It’s packed" : "It’s actually manageable";
  let reply = `${label}: ${fmtHours(bd.sessionHours + bd.commitmentHours)} booked of ${fmtHours(bd.capacityHours)} available (${pct}%). ${verdict}${biggest ? `, mostly because of ${biggest.title} (${fmtHours(biggest.hours)})` : ""}.`;
  if (items.length) reply += `\n${items.map((i) => i.text).join("\n")}`;
  if (bd.due.length) reply += `\n• Due ${fmtDay(day, now)}: ${bd.due.map((t) => t.title).join(", ")}`;
  if (bd.sessions.length) reply += `\nSessions are placed earliest-deadline-first, so work due soon lands here.`;

  const actions: Action[] = [];
  if (suggested) {
    reply += `\n\n(Based on a suggested plan — approve one with “Generate weekly plan”.)`;
  } else if (pct > 75 && bd.sessions.length) {
    const endOfNextDay = day + 2 * DAY;
    const rank: Record<Priority, number> = { Low: 0, Medium: 1, High: 2 };
    const movable = bd.sessions
      .map((b) => ({ b, t: tasks.find((t) => t.id === b.taskId) }))
      .filter((x) => x.t && ms(x.t.deadline) > endOfNextDay)
      .sort((x, y) => rank[x.t.priority] - rank[y.t.priority] || ms(y.t.deadline) - ms(x.t.deadline));
    for (const { b } of movable) {
      const r = rescheduleBlocks([b], blocks.filter((x) => x.id !== b.id), tasks, prefs, now, [{ start: day, end: day + DAY }]);
      const to = r.moves[0]?.to;
      if (to && !r.moves[0].late) {
        actions.push({ type: "move_session", blockId: b.id, start: to.start });
        reply += `\n\nI can move ${b.title} (${fmtRange(ms(b.start), ms(b.end))}) to ${when(to.start, to.end)} to lighten ${fmtDay(day, now)}. Preview below.`;
        break;
      }
    }
  }
  return { reply, actions };
}

function fitAnswer(text: string, snap: Snapshot) {
  const { tasks, prefs, now } = snap;
  const p = parseCommitment(text, prefs, now);
  if (!p.hours) return { reply: "How long would it take? Try something like “Can I fit a 3-hour project by Friday?”", actions: [] as Action[] };
  const title = cap(
    p.title
      .replace(/^(can|could|should)\s+i\s+(fit|take on|take|add|handle|squeeze in|squeeze|manage|do)\s+(in\s+)?/i, "")
      .replace(/^(a|an|the|my|another)\s+/i, "")
      .replace(/\b(this|next) week\b|\bin\b\s*$|\?/gi, "")
      .trim(),
  ) || "New task";
  const r = checkFit({ title, hours: p.hours, deadline: p.deadline }, tasks, prefs, now);
  const lead = r.verdict === "Fits" ? "Yes — it fits." : r.verdict === "Tight" ? "It fits, but it’s tight." : "Not without overloading you.";
  let reply = `${lead} ${r.reason}${r.bestWindow ? `\nBest window: ${r.bestWindow}.` : ""}`;
  const actions: Action[] = [];
  if (r.verdict !== "Overload") {
    const taskType: TaskType = /project/i.test(title) ? "Project" : /exam|quiz/i.test(title) ? "Exam" : /read/i.test(title) ? "Reading" : "Assignment";
    actions.push({ type: "add_task", title, taskType, deadline: toLocalInput(new Date(p.deadline)), estHours: Math.round(p.hours * 4) / 4, priority: "Medium" });
    reply += "\nWant to add it? Here’s a preview.";
  } else {
    reply += "\nConsider a later deadline, a smaller first step, or freeing an evening.";
  }
  return { reply, actions };
}

function explainAnswer(lower: string, snap: Snapshot) {
  const { tasks, prefs, now } = snap;
  const { blocks, suggested, summary } = planForAnswers(snap);
  const rules = `Why: earliest deadlines first, then priority; sessions of up to 90 min with ${prefs.breakMinutes}-min breaks; at most 3h of one task per day unless it’s due within 2 days; fixed commitments never move.`;
  const task = findTask(lower, tasks);
  let reply: string;
  if (task) {
    const sessions = blocks.filter((b) => b.taskId === task.id);
    if (isFixed(task)) reply = `${task.title} is a fixed ${commitmentNoun(task.type)} (${when(task.deadline)}), so I schedule work around it and never move it.`;
    else if (!isOpen(task)) reply = `${task.title} is complete, so it has no sessions.`;
    else if (!sessions.length) reply = `${task.title} has no sessions in the next 7 days — ${ms(task.deadline) > now + 7 * DAY ? "its deadline is further out, so nearer deadlines come first" : "there wasn’t room before its deadline. Try replanning or adding available hours"}.`;
    else {
      const h = sessions.reduce((s, b) => s + hoursBetween(b.start, b.end), 0);
      reply = `${task.title}: ${sessions.length} session${sessions.length === 1 ? "" : "s"}, ${fmtHours(h)} of the ${fmtHours(remainingHours(task))} left (due ${fmtDay(ms(task.deadline), now)}).\n${sessions.slice(0, 4).map((b) => `• ${when(b.start, b.end)} — ${b.reason ?? "fits your free time"}`).join("\n")}\n${rules}`;
    }
  } else {
    reply = `${summary}\n${blocks.slice(0, 3).map((b) => `• ${when(b.start, b.end)} ${b.title} — ${b.reason ?? ""}`).join("\n")}\n${rules}`;
  }
  if (suggested) reply += `\n(This is a suggested plan — not approved yet.)`;
  return { reply, actions: [] as Action[] };
}

// ---------- follow-up questions (offline) ----------

type Pending =
  | { kind: "choose"; userId: string; verb: "delete" | "replace"; options: Item[]; replacement?: string }
  | { kind: "chooseTask"; userId: string; target: Item; tasks: Task[]; time?: NewItem }
  | { kind: "post"; userId: string; draft: PostDraft; awaiting: "section" | "confirm" | "date" | "time" };

/** The one open question the assistant is waiting on (per tab). Cleared on answer, cancel, or a new request. */
let pending: Pending | null = null;
export const clearPending = () => { pending = null; };

const CANCEL_RE = /^\s*(cancel|never ?mind|nevermind|stop|wag na|huwag na|hindi na|ayoko na)\b/i;
const YES_RE = /^\s*(y|yes|yep|yeah|yup|oo|opo|oho|sige|tama|correct|right|ok|okay|go)\b/i;
const NO_RE = /^\s*(n|no|nope|hindi|di|mali|wrong)\b/i;
const ORDINALS: [RegExp, number][] = [
  [/\b(first|una|unang|1st)\b/, 1], [/\b(second|pangalawa|ikalawa|2nd)\b/, 2], [/\b(third|pangatlo|ikatlo|3rd)\b/, 3],
  [/\b(fourth|pang-?apat|ikaapat|4th)\b/, 4], [/\b(fifth|panglima|ikalima|5th)\b/, 5],
];

function pickIndex(lower: string, n: number): number {
  const num = lower.match(/^\s*#?(\d{1,2})\b/);
  if (num) return +num[1] >= 1 && +num[1] <= n ? +num[1] - 1 : -1;
  if (/\b(last|huli|huling)\b/.test(lower)) return n - 1;
  const o = ORDINALS.find(([re]) => re.test(lower));
  return o && o[1] <= n ? o[1] - 1 : -1;
}

const numbered = (labels: string[]) => labels.map((l, i) => `${i + 1}. ${l}`).join("\n");
type OfflineReply = { reply: string; actions: Action[] };
const say = (reply: string, actions: Action[] = []): OfflineReply => ({ reply, actions });

function removeFlow(description: string, snap: Snapshot): OfflineReply {
  const found = matchItems(description, catalogFor(snap), snap.now);
  if (!found.length) return say(`I couldn’t find anything matching “${description.trim()}” in your schedule, so nothing was changed. Try including the name, day or time.`);
  if (found.length > 1) {
    pending = { kind: "choose", userId: snap.user.id, verb: "delete", options: found.slice(0, 6) };
    return say(`I found ${found.length} matches. Which one should I remove?\n${numbered(found.slice(0, 6).map((i) => i.label))}\nReply with the number (or “cancel”).`);
  }
  return say("Here’s a preview — nothing is removed until you press Apply.", [{ type: "delete_item", target: found[0].ref }]);
}

function buildReplace(target: Item, replacement: string, snap: Snapshot): OfflineReply {
  const r = parseReplacement(replacement, target, snap.tasks, snap.prefs, snap.now);
  if ("error" in r) return say(r.error);
  if ("choose" in r) {
    pending = { kind: "chooseTask", userId: snap.user.id, target, tasks: r.choose.slice(0, 6) };
    return say(`Which task should replace it?\n${numbered(r.choose.slice(0, 6).map((t) => describeTask(t, snap.now)))}\nReply with the number.`);
  }
  return say("Here’s the change — the old item is crossed out. Nothing changes until you press Apply.", [{ type: "replace_item", target: target.ref, newItem: r.patch }]);
}

function replaceFlow(description: string, replacement: string, snap: Snapshot): OfflineReply {
  const found = matchItems(description, catalogFor(snap), snap.now);
  if (!found.length) return say(`I couldn’t find anything matching “${description.trim()}” in your schedule, so nothing was changed.`);
  if (found.length > 1) {
    pending = { kind: "choose", userId: snap.user.id, verb: "replace", options: found.slice(0, 6), replacement };
    return say(`I found ${found.length} matches. Which one should I replace?\n${numbered(found.slice(0, 6).map((i) => i.label))}\nReply with the number (or “cancel”).`);
  }
  return buildReplace(found[0], replacement, snap);
}

const sectionList = (snap: Snapshot) => snap.sections.map((x) => `${x.name} (${x.subject}, code ${x.code})`).join(", ");

/** Walk a post-deadline draft forward, asking for whatever is still missing. */
function continuePost(draft: PostDraft, snap: Snapshot): OfflineReply {
  const ask = (awaiting: "section" | "confirm" | "date" | "time", reply: string) => {
    pending = { kind: "post", userId: snap.user.id, draft, awaiting };
    return say(reply);
  };
  if (!snap.sections.length) { pending = null; return say("You don’t have any sections yet — create one in My Sections first."); }
  if (draft.guesses.length) {
    const g = draft.guesses[0];
    const sec = snap.sections.find((x) => x.id === g.sectionId);
    return ask("confirm", `I don’t have a section called “${g.said}”. Did you mean ${sec.name} (${sec.subject})? Reply yes or no.`);
  }
  if (!draft.sectionIds.length) {
    const unknown = draft.unknown.length ? `I couldn’t find “${draft.unknown.join("”, “")}”. ` : "";
    return ask("section", `${unknown}Which section should get it? Your sections: ${sectionList(snap)} — or say “all my sections”.`);
  }
  if (draft.day === undefined) return ask("date", `Which date is the ${kindLabel(draft.kind).toLowerCase()}? (e.g. “Friday”, “Dec 12”, “bukas”)`);
  if (!draft.clock) {
    if (draft.kind === "exam" || draft.kind === "quiz") return ask("time", `What time on ${fmtDay(draft.day, snap.now)}?`);
    draft.clock = { start: 23 + 59 / 60 }; // assignments/projects default to end of day
  }
  const at = (h: number) => toLocalInput(new Date(draft.day + Math.round(h * 60) * 60_000));
  const start = at(draft.clock.start);
  const end = draft.clock.end !== undefined ? at(draft.clock.end) : undefined;
  if (ms(start) <= snap.now) {
    draft.clock = undefined;
    const past = draft.day < dayStart(snap.now);
    if (past) draft.day = undefined;
    return ask(past ? "date" : "time", `${when(start)} has already passed. Which ${past ? "date" : "time"} should I use instead?`);
  }
  pending = null;
  return say("Here’s a preview — nothing is posted until you press Apply.", [
    { type: "post_section_deadline", sectionIds: draft.sectionIds, title: draft.title, kind: draft.kind, start, end, notes: draft.notes },
  ]);
}

/** Try to treat a message as the answer to the pending question. Returns null if it isn't one. */
function answerPending(text: string, snap: Snapshot): OfflineReply | null {
  const p = pending;
  if (!p || p.userId !== snap.user?.id) { pending = null; return null; }
  const lower = text.toLowerCase().trim();
  if (CANCEL_RE.test(lower)) { pending = null; return say("Okay — cancelled. Nothing was changed."); }
  const looksNew = lower.split(/\s+/).length > 7;

  if (p.kind === "choose" || p.kind === "chooseTask") {
    const labels = p.kind === "choose" ? p.options.map((o) => o.label) : p.tasks.map((t) => describeTask(t, snap.now));
    let idx = pickIndex(lower, labels.length);
    if (idx < 0 && p.kind === "choose") {
      const m = matchItems(text, p.options, snap.now);
      if (m.length === 1) idx = p.options.indexOf(m[0]);
    }
    if (idx < 0) {
      if (looksNew) { pending = null; return null; }
      return say(`Reply with a number from 1 to ${labels.length}, or “cancel”.\n${numbered(labels)}`);
    }
    pending = null;
    if (p.kind === "chooseTask") {
      const t = p.tasks[idx];
      return say("Here’s the change. Nothing changes until you press Apply.", [{ type: "replace_item", target: p.target.ref, newItem: { ...(p.time ?? {}), taskId: t.id, title: t.title } }]);
    }
    const chosen = p.options[idx];
    if (p.verb === "delete") return say("Here’s a preview — nothing is removed until you press Apply.", [{ type: "delete_item", target: chosen.ref }]);
    return buildReplace(chosen, p.replacement ?? "", snap);
  }

  // post-deadline questions
  const d = p.draft;
  if (p.awaiting === "confirm") {
    const g = d.guesses.shift();
    if (YES_RE.test(lower)) { if (g && !d.sectionIds.includes(g.sectionId)) d.sectionIds.push(g.sectionId); }
    else if (!NO_RE.test(lower)) {
      d.guesses.unshift(g);
      const r = resolveSections(text, snap.sections);
      if (!r.ids.length && !r.guesses.length) { if (looksNew) { pending = null; return null; } return say("Please reply yes or no (or “cancel”)."); }
      d.guesses = r.guesses;
      d.sectionIds = [...new Set([...d.sectionIds, ...r.ids])];
    }
    return continuePost(d, snap);
  }
  if (p.awaiting === "section") {
    const r = resolveSections(text, snap.sections);
    const idx = pickIndex(lower, snap.sections.length);
    if (r.ids.length || r.guesses.length) { d.sectionIds = r.ids; d.guesses = r.guesses; d.unknown = []; }
    else if (idx >= 0) { d.sectionIds = [snap.sections[idx].id]; d.unknown = []; }
    else { if (looksNew) { pending = null; return null; } return say(`Which section? ${sectionList(snap)} — or “all my sections”.`); }
    return continuePost(d, snap);
  }
  const day = parseDay(lower, snap.now);
  const clock = parseClock(lower);
  if (p.awaiting === "date") {
    if (day === undefined) { if (looksNew) { pending = null; return null; } return say("Which date? For example “Friday”, “Dec 12” or “bukas”."); }
    d.day = day;
    if (clock) d.clock = clock;
    return continuePost(d, snap);
  }
  if (!clock && day === undefined) { if (looksNew) { pending = null; return null; } return say("What time? For example “8am” or “1–3pm”."); }
  if (day !== undefined) d.day = day;
  if (clock) d.clock = clock;
  return continuePost(d, snap);
}

// ---------- professor roster questions ----------

const ROSTER_COUNT_RE = /\b(how many|ilan|ilang|number of|count|total)\b/;
const ROSTER_WORD_RE = /\b(students?|estudyante|mag-?aaral|pending|requests?|enrolled|handle|hawak)\b/;
const ROSTER_LIST_RE = /\b(who are|who's in|list|names?|roster|sino|sinu-?sino)\b/;
const YEAR_RE = /\b(1st|first|2nd|second|3rd|third|4th|fourth|5th|fifth|una|ikalawa|ikatlo|ikaapat)[\s-]*(year|yr|taon)\b|\b(year|yr)[\s-]*([1-5])\b|\b(no year|year not set|walang year)\b/;

function yearFrom(lower: string): string | null {
  const m = lower.match(YEAR_RE);
  if (!m) return null;
  if (m[5]) return YEAR_NOT_SET;
  const word = (m[1] ?? m[4] ?? "").replace("una", "1st").replace("ikalawa", "2nd").replace("ikatlo", "3rd").replace("ikaapat", "4th");
  return yearBucket(word);
}

const pl = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const yearPhrase = (y: string) => (y === YEAR_NOT_SET ? "with no year level set" : y.toLowerCase().replace(" year", "-year"));

/**
 * "How many students do I handle?", "how many 3rd year students?", "how many in BSIT 3A?",
 * "how many pending requests?", "who are my students in BSCS 2B?". Counts by default;
 * names only when the roster is asked for. Uses profile fields only.
 */
function rosterAnswer(text: string, snap: Snapshot): OfflineReply | null {
  const r = snap.roster;
  if (!r) return null;
  const lower = text.toLowerCase();
  const wantsList = ROSTER_LIST_RE.test(lower) && /\b(students?|roster|estudyante|class|section)\b/.test(lower);
  const counting = ROSTER_COUNT_RE.test(lower) && (ROSTER_WORD_RE.test(lower) || YEAR_RE.test(lower));
  if (!wantsList && !counting) return null;
  if (!r.perSection.length) return say("You don’t have any sections yet — create one in My Sections first.");

  const res = resolveSections(text, snap.sections);
  const guess = !res.ids.length && res.guesses.length ? res.guesses[0] : null;
  const sectionIds = res.all ? [] : res.ids.length ? res.ids : guess ? [guess.sectionId] : [];
  const lead = guess ? `I don’t have a section called “${guess.said}” — assuming you mean ${r.perSection.find((x) => x.id === guess.sectionId)?.name}. ` : "";
  if (!sectionIds.length && res.unknown.length) return say(`I couldn’t find a section called “${res.unknown[0]}”. Your sections: ${r.perSection.map((x) => x.name).join(", ")}.`);

  const year = yearFrom(lower);
  const inScope = r.students.filter((st) => (!sectionIds.length || st.sectionIds.some((id) => sectionIds.includes(id))) && (!year || st.year === year));
  const scopeName = sectionIds.length ? r.perSection.filter((x) => sectionIds.includes(x.id)).map((x) => x.name).join(" and ") : "";

  if (/\b(pending|requests?|naghihintay)\b/.test(lower) && !wantsList) {
    const rows = r.perSection.filter((x) => !sectionIds.length || sectionIds.includes(x.id));
    const total = rows.reduce((n, x) => n + x.pending, 0);
    return say(`${lead}You have ${pl(total, "pending join request")}${scopeName ? ` in ${scopeName}` : ""}.${rows.length > 1 ? `\n${rows.map((x) => `• ${x.name}: ${x.pending}`).join("\n")}` : ""}${total ? "\nAccept or decline them in My Sections." : ""}`);
  }

  if (wantsList) {
    if (!inScope.length) return say(`${lead}No accepted students${year ? ` ${yearPhrase(year)}` : ""}${scopeName ? ` in ${scopeName}` : ""} yet.`);
    const lines = inScope.map((st) => `• ${st.name} — ${st.year}${st.sectionIds.length > 1 ? ` (in ${st.sectionIds.length} of your sections)` : ""}`);
    return say(`${lead}${scopeName || "Your"} roster${year ? ` (${year})` : ""} — ${pl(inScope.length, "student")}:\n${lines.join("\n")}`);
  }

  if (year) {
    return say(`${lead}You have ${pl(inScope.length, `${yearPhrase(year)} student`)}${scopeName ? ` in ${scopeName}` : " across your sections"}.`);
  }
  if (sectionIds.length) {
    const rows = r.perSection.filter((x) => sectionIds.includes(x.id));
    const body = rows.map((x) => `${x.name} (${x.subject}) has ${pl(x.accepted, "accepted student")}${x.pending ? ` and ${pl(x.pending, "pending request")}` : ""}.`).join("\n");
    const mix = r.byYear.map((y) => ({ y: y.year, n: inScope.filter((st) => st.year === y.year).length })).filter((x) => x.n);
    return say(`${lead}${body}${mix.length ? `\nBy year: ${mix.map((x) => `${x.y === YEAR_NOT_SET ? "not set" : x.y.replace(" Year", "")} ${x.n}`).join(" · ")}` : ""}`);
  }
  const shared = r.students.filter((st) => st.sectionIds.length > 1).length;
  const mix = r.byYear.filter((y) => y.count).map((y) => `${y.year === YEAR_NOT_SET ? "not set" : y.year.replace(" Year", "")} ${y.count}`).join(" · ");
  return say(`You handle ${pl(r.total, "unique student")} across ${pl(r.perSection.length, "section")}${shared ? ` (${shared} in more than one section, counted once)` : ""}.\n${r.perSection.map((x) => `• ${x.name} (${x.subject}): ${x.accepted}${x.pending ? ` + ${x.pending} pending` : ""}`).join("\n")}\nBy year: ${mix}`);
}

function postedAnswer(snap: Snapshot): OfflineReply {
  const weekAgo = snap.now - 7 * DAY;
  const list = snap.deadlines
    .filter((d) => new Date(d.createdAt).getTime() >= weekAgo || (ms(d.due) >= snap.now && ms(d.due) < snap.now + 7 * DAY))
    .sort((a, b) => a.due.localeCompare(b.due));
  if (!list.length) return say("You haven’t posted any deadlines this week, and none are due in the next 7 days.");
  const lines = list.map((d) => {
    const sec = snap.sections.find((x) => x.id === d.sectionId);
    return `• ${describeDeadline(d, snap.sections, snap.now)} · ${sec?.studentIds.length ?? 0} students · ${snap.linked[d.id] ?? 0} added it to their plan`;
  });
  return say(`Deadlines you posted this week or that are due soon:\n${lines.join("\n")}`);
}

export function offlineTurn(text: string, snap: Snapshot): { reply: string; actions: Action[] } {
  const lower = text.toLowerCase().trim();
  const { prefs, now, tasks, plan } = snap;
  const professor = snap.user?.role === "Professor";

  if (/^(hi|hello|hey|kumusta|help|what can you do)\b/.test(lower) && lower.length < 40) return { reply: HELP + (professor ? PROF_HELP : ""), actions: [] };

  const removeMatch = text.match(REMOVE_RE);
  if (removeMatch) return removeFlow(removeMatch[1], snap);
  const replaceMatch = text.match(REPLACE_RE);
  if (replaceMatch) return replaceFlow(replaceMatch[1], replaceMatch[2], snap);

  if (professor) {
    const roster = rosterAnswer(text, snap);
    if (roster) return roster;
  }
  if (professor && /\b(deadlines?|posted|na-?post)\b/.test(lower) && /\b(what|which|show|list|ano|anong|did i|i posted|ko)\b/.test(lower)) return postedAnswer(snap);
  // A student asking to post *to a section* gets a clear answer; "add a quiz deadline Friday" for themselves still works below.
  if (isPostRequest(lower) && (/\b(sections?|class(es)?|students?)\b/.test(lower) || /\b[a-z]{2,5}[\s-]?\d[a-z]\b/.test(lower))) {
    if (!professor) return say("Only professors can post deadlines to sections. To track a class deadline yourself, add it as a task — or use “Add to my plan” in My Classes.");
  }
  if (professor && isPostRequest(lower)) return continuePost(parsePostRequest(text, snap.sections, now), snap);

  if (/\b(replan|re-plan|catch up|reschedule|rebuild (my )?plan|redo (my )?plan)\b/.test(lower)) {
    const missed = plan ? missedBlocks(plan.blocks, tasks, now).length : 0;
    const left = tasks.filter((t) => !isFixed(t) && isOpen(t)).reduce((s, t) => s + remainingHours(t), 0);
    return {
      reply: `${missed ? `You have ${missed} missed session${missed === 1 ? "" : "s"}. ` : ""}I’ll rebuild your plan from now around ${fmtHours(left)} of unfinished work. Completed sessions stay as they are.`,
      actions: [{ type: "replan" }],
    };
  }

  if ((/\bwhy\b/.test(lower) && /\b(packed|busy|full|heavy|overloaded|crowded|hectic|so much)\b/.test(lower)) || /\bwhat('s| is)\s+(on|planned|scheduled)\b/.test(lower)) {
    return dayAnswer(lower, snap);
  }

  if (/\b(can|could|should)\s+i\b/.test(lower) && /\b(fit|take|add|handle|squeeze|manage)\b/.test(lower)) return fitAnswer(text, snap);

  if (/\b(why|explain|how come)\b/.test(lower) && /\b(plan|schedul\w*|sessions?|put|placed|slot\w*|order|on (mon|tue|wed|thu|fri|sat|sun)\w*)\b/.test(lower)) {
    return explainAnswer(lower, snap);
  }

  if (!EDIT_WORDS.test(lower)) {
    const ev = parseEvent(text, prefs, now);
    if (ev && (ev.start !== undefined || EVENT_WORDS.test(lower)) && (EVENT_WORDS.test(lower) || ev.missing === undefined)) {
      if (ev.missing) return { reply: `What time is ${ev.title}? For example: “${ev.title} Friday 6–10 PM”.`, actions: [] };
      const start = toLocalInput(new Date(ev.start));
      const end = toLocalInput(new Date(ev.end));
      return {
        reply: `Got it — ${ev.title}, ${when(start, end)}. I’ll treat it as a fixed ${commitmentNoun(ev.type)} and plan around it. Here’s the impact:`,
        actions: [{ type: "add_commitment", title: ev.title, commitmentType: ev.type, start, end }],
      };
    }
  }

  if (/\b(workload|my week|how('s| is| am)|on track|conflicts?|overload\w*|capacity|free time|available|busy)\b/.test(lower)) return workloadAnswer(snap);

  if (/\b(why|explain)\b/.test(lower)) return explainAnswer(lower, snap);

  return {
    reply: EDIT_WORDS.test(lower)
      ? `In offline mode I can’t edit existing tasks from chat — open the task on your Dashboard to change it, or add a Gemini key in Settings.\n\n${HELP}`
      : `I couldn’t map that to a planning action offline.\n\n${HELP}`,
    actions: [],
  };
}

// ---------- Gemini context + dispatcher ----------

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function buildContext(snap: Snapshot) {
  const { tasks, prefs, plan, now } = snap;
  const wl = computeWorkload(tasks, prefs, now);
  const { blocks, suggested, summary } = planForAnswers(snap);
  const base = new Date(dayStart(now));
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    const bd = dayBreakdown(d.getTime(), blocks, tasks, prefs, now);
    return { date: toLocalInput(new Date(bd.day)).slice(0, 10), weekday: DAY_NAMES[new Date(bd.day).getDay()], capacityHours: +bd.capacityHours.toFixed(1), sessionHours: +bd.sessionHours.toFixed(1), commitmentHours: +bd.commitmentHours.toFixed(1), loadPct: Math.round(bd.loadPct), due: bd.due.map((t) => t.title) };
  });
  return {
    now: `${toLocalInput(new Date(now))} (${new Date(now).toLocaleDateString("en-US", { weekday: "long" })})`,
    availability: { workingDays: prefs.workingDays.map((d) => DAY_NAMES[d]), workStart: prefs.workStart, workEnd: prefs.workEnd, breakMinutes: prefs.breakMinutes },
    workload: { committedHours: +wl.committedHours.toFixed(1), capacityHours: +wl.capacityHours.toFixed(1), loadPct: Math.round(wl.loadPct), status: wl.status },
    conflicts: detectConflicts(tasks, prefs, now, futureBlocks(plan, now)).slice(0, 6).map((c) => ({ title: c.title, detail: c.detail })),
    tasks: tasks.filter((t) => !isFixed(t) && isOpen(t)).slice(0, 40).map((t) => ({ id: t.id, title: t.title, type: t.type, deadline: t.deadline, estHours: t.estHours, progress: t.progress, remainingHours: +remainingHours(t).toFixed(2), priority: t.priority })),
    commitments: fixedCommitments(tasks).filter((c) => c.end > now).slice(0, 30).map((c) => ({ id: c.task.id, title: c.task.title, type: c.task.type, start: c.task.deadline, end: toLocalInput(new Date(c.end)) })),
    role: snap.user?.role,
    // Everything this user may remove or replace (targetKind + targetId for delete_item / replace_item).
    items: catalogFor(snap).slice(0, 80).map((i) => ({ targetKind: i.ref.kind, targetId: i.ref.id, label: i.label, start: toLocalInput(new Date(i.start)), end: i.end ? toLocalInput(new Date(i.end)) : null })),
    sections: snap.user?.role === "Professor" ? snap.sections.map((x) => ({ id: x.id, name: x.name, subject: x.subject, code: x.code, acceptedStudents: x.studentIds.length })) : undefined,
    // Professor roster: aggregated counts plus names/year levels for roster requests. No tasks, schedules or wellness data.
    roster: snap.roster
      ? {
          uniqueStudents: snap.roster.total,
          byYear: snap.roster.byYear,
          perSection: snap.roster.perSection.map((x) => ({ name: x.name, subject: x.subject, acceptedStudents: x.accepted, pendingRequests: x.pending })),
          pendingRequests: snap.roster.pending,
          students: snap.roster.students.map((st) => ({ name: st.name, yearLevel: st.year, sections: st.sectionIds.map((id) => snap.sections.find((x) => x.id === id)?.name) })),
        }
      : undefined,
    postedDeadlines: snap.user?.role === "Professor" ? snap.deadlines.map((d) => ({ id: d.id, sectionId: d.sectionId, title: d.title, kind: d.kind ?? "assignment", start: d.due, end: d.endsAt ?? null, notes: d.notes ?? null, createdAt: d.createdAt, studentsWithItInPlan: snap.linked[d.id] ?? 0 })) : undefined,
    plan: {
      approved: !suggested,
      note: suggested ? "Not approved yet — a suggestion. move_session is not possible; propose replan to create one." : undefined,
      summary,
      sessions: blocks.slice(0, 50).map((b) => ({ blockId: suggested ? null : b.id, taskId: b.taskId, title: b.title, start: b.start, end: b.end, reason: b.reason })),
      missedSessions: plan ? missedBlocks(plan.blocks, tasks, now).length : 0,
    },
    days,
  };
}

export interface Turn {
  reply: string;
  proposal: Proposal | null;
  source: "gemini" | "offline";
  model?: string; // Gemini model that answered
  quota?: boolean; // offline because the Gemini limit was reached
  note?: string;
}

export async function respond(text: string, history: { role: "user" | "assistant"; text: string }[]): Promise<Turn> {
  const snap = snapshot();
  let note: string | undefined;
  let quota = false;
  // An answer to an offline follow-up question ("2", "yes", "Friday") is resolved locally first.
  const answered = pending ? answerPending(text, snap) : null;
  if (answered) return { reply: answered.reply, proposal: answered.actions.length ? simulate(answered.actions, snap) : null, source: "offline" };
  if (snap.prefs.geminiKey) {
    try {
      const raw = await assistantChat(snap.prefs.geminiKey, modelChain(snap.prefs), buildContext(snap), history, text);
      const { actions, dropped } = normalizeActions(raw.actions, snap);
      const reply = raw.reply + (dropped ? `\n\n(I left out ${dropped} suggested change${dropped === 1 ? "" : "s"} that didn’t match your data.)` : "");
      return { reply, proposal: actions.length ? simulate(actions, snap) : null, source: "gemini", model: getGeminiStatus().lastModel };
    } catch (e) {
      if (e instanceof QuotaError) {
        quota = true;
        note = e.message; // "Daily Gemini limit reached, using offline mode"
      } else note = `${(e as Error).message} — answered with the offline assistant.`;
    }
  }
  pending = null;
  const off = offlineTurn(text, snap);
  return { reply: off.reply, proposal: off.actions.length ? simulate(off.actions, snap) : null, source: "offline", note, quota };
}
