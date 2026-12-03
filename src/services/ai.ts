import type { PlanBlock, Prefs, Task } from "../types";
import { toLocalInput, uid } from "./store";
import {
  fmtHours, freeSlots, generateRulePlan, horizon, isFixed, isOpen, ms, remainingHours, unscheduledFor, validateBlocks,
  type FitResult, type PlanDraft,
} from "./scheduler";
import { DEFAULT_CHAIN, ENDPOINT, getGeminiStatus, isLimited, limitFor, limitFromError, markLimited, markUsed, modelChain } from "./geminiModels";

/**
 * Gemini integration. Every call requests strict JSON (responseSchema), and the
 * parsed result is re-validated locally. Any failure → callers fall back to the
 * rule-based result, so the app works identically with no key or offline.
 */

const TIMEOUT_MS = 25_000;

export class AIError extends Error {}

/** Every model in the chain is out of quota (or rate-limited) — callers switch to offline mode quietly. */
export class QuotaError extends AIError {
  constructor(public daily: boolean) {
    super(daily ? "Daily Gemini limit reached, using offline mode" : "Gemini is rate-limited right now, using offline mode");
  }
}

type Schema = Record<string, unknown>;

interface CallOptions<T> {
  key: string;
  models?: string[]; // fallback chain, first = preferred
  system: string;
  prompt: string;
  schema: Schema;
  validate: (raw: unknown) => T | null;
}

async function requestModel(model: string, key: string, body: unknown): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    // Header auth works for every key format (AIza…, AQ…), so keys are never format-checked.
    return await fetch(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    throw new AIError((e as Error).name === "AbortError" ? "Gemini took too long to respond" : "Couldn't reach Gemini (network)");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Try each model in the chain. 429 / RESOURCE_EXHAUSTED marks that model limited
 * (until the daily reset, or the suggested retry delay) and moves on; a missing or
 * overloaded model is skipped; key errors stop immediately. If every model is
 * limited, a QuotaError tells callers to use the offline path.
 */
export async function callGemini<T>({ key, models, system, prompt, schema, validate }: CallOptions<T>): Promise<T> {
  if (!key) throw new AIError("No Gemini key");
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new AIError("You're offline");
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 0.2 },
  };
  const chain = models?.length ? models : DEFAULT_CHAIN;
  const usable = chain.filter((m) => !isLimited(m));
  if (!usable.length) throw new QuotaError(chain.some((m) => limitFor(m)?.daily));

  let limitedNow = false;
  let dailyNow = chain.some((m) => limitFor(m)?.daily);
  let lastError: AIError | null = null;
  for (const model of usable) {
    const res = await requestModel(model, key, body);
    if (res.ok) {
      const data = await res.json();
      const text: string = (data?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("");
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new AIError("Gemini returned invalid JSON");
      }
      const valid = validate(parsed);
      if (valid === null) throw new AIError("Gemini's answer didn't match the expected format");
      markUsed(model);
      return valid;
    }
    let errBody: { error?: { message?: string; status?: string } } = {};
    try {
      errBody = await res.json();
    } catch {
      // ignore
    }
    const code = errBody.error?.status ?? "";
    const detail = errBody.error?.message ?? "";
    if (res.status === 429 || code === "RESOURCE_EXHAUSTED") {
      const info = limitFromError(errBody);
      markLimited(model, info);
      limitedNow = true;
      dailyNow ||= info.daily;
      continue; // next model in the chain
    }
    if (res.status === 404 || res.status === 503 || code === "NOT_FOUND" || code === "UNAVAILABLE") {
      lastError = new AIError(res.status === 404 ? `Model “${model}” isn’t available for this key` : "Gemini is overloaded");
      continue;
    }
    if ((res.status === 400 && /api key/i.test(detail)) || res.status === 401 || res.status === 403) throw new AIError("Gemini rejected the API key");
    throw new AIError(`Gemini error ${res.status}`);
  }
  if (limitedNow || chain.length > usable.length || !lastError) throw new QuotaError(dailyNow);
  throw lastError;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const LOCAL_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const localDT = (v: unknown) => (isStr(v) && LOCAL_DT.test(v) ? v.slice(0, 16) : null);
const describeNow = (now: number) => `${toLocalInput(new Date(now))} (${new Date(now).toLocaleDateString("en-US", { weekday: "long" })})`;

// ---------- weekly plan ----------

const PLAN_SCHEMA: Schema = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    blocks: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { taskId: { type: "STRING" }, start: { type: "STRING" }, end: { type: "STRING" }, reason: { type: "STRING" } },
        required: ["taskId", "start", "end", "reason"],
      },
    },
  },
  required: ["summary", "blocks"],
};

const PLAN_SYSTEM = `You are Planova, a workload-aware academic planner for university students and professors.
You schedule focus sessions for tasks inside the user's free time. Hard rules:
- Every session must lie completely inside one of the given free slots.
- Sessions are 30–90 minutes, and consecutive sessions are separated by at least the given break length.
- A session must end before its task's deadline (overdue tasks: schedule as early as possible).
- Total scheduled hours per task must not exceed its remainingHours.
- Prefer earliest deadline first, then higher priority; spread large tasks over several days instead of cramming.
- Never invent tasks. Use the exact taskId values given.
Times are local, formatted YYYY-MM-DDTHH:mm. "reason" is at most 12 words. "summary" is at most 2 friendly sentences explaining the plan's logic. If not everything fits, say so honestly in the summary.`;

export async function generatePlanAI(tasks: Task[], prefs: Prefs, now = Date.now()): Promise<PlanDraft> {
  const h = horizon(now);
  const work = tasks.filter((t) => !isFixed(t) && isOpen(t) && remainingHours(t) > 0);
  const byId = new Map(work.map((t) => [t.id, t]));
  const slots = freeSlots(tasks, prefs, now, h.end);
  const prompt = JSON.stringify({
    now: describeNow(now),
    breakMinutes: prefs.breakMinutes,
    tasks: work.map((t) => ({ taskId: t.id, title: t.title, type: t.type, deadline: t.deadline, remainingHours: Math.round(remainingHours(t) * 4) / 4, priority: t.priority })),
    freeSlots: slots.map((s) => ({ start: toLocalInput(new Date(s.start)), end: toLocalInput(new Date(s.end)) })),
  });

  const raw = await callGemini({
    key: prefs.geminiKey,
    models: modelChain(prefs),
    system: PLAN_SYSTEM,
    prompt,
    schema: PLAN_SCHEMA,
    validate: (v) => {
      if (!isObj(v) || !isStr(v.summary) || !Array.isArray(v.blocks)) return null;
      return {
        summary: v.summary.trim(),
        blocks: v.blocks.filter(isObj).map((b) => ({ taskId: String(b.taskId ?? ""), start: localDT(b.start), end: localDT(b.end), reason: isStr(b.reason) ? b.reason.slice(0, 120) : "" })),
      };
    },
  });

  // Enforce constraints locally: drop anything invalid, outside free time, or over budget.
  const candidates: PlanBlock[] = raw.blocks
    .filter((b) => b.start && b.end && byId.has(b.taskId))
    .map((b) => ({ id: uid(), taskId: b.taskId, title: byId.get(b.taskId).title, start: b.start, end: b.end, reason: b.reason }));
  const issues = validateBlocks(candidates, tasks, prefs, now);
  const inFree = (b: PlanBlock) => slots.some((s) => ms(b.start) >= s.start && ms(b.end) <= s.end);
  const budget = new Map(work.map((t) => [t.id, remainingHours(t) + 0.25]));
  const kept: PlanBlock[] = [];
  for (const b of [...candidates].sort((a, c) => a.start.localeCompare(c.start))) {
    if (issues[b.id] || !inFree(b)) continue;
    const hours = (ms(b.end) - ms(b.start)) / 3_600_000;
    if (hours > 1.5 + 0.01 || (budget.get(b.taskId) ?? 0) < hours) continue;
    budget.set(b.taskId, budget.get(b.taskId) - hours);
    kept.push(b);
  }
  const dropped = raw.blocks.length - kept.length;
  if ((work.length && !kept.length) || dropped > Math.max(1, raw.blocks.length * 0.25)) {
    throw new AIError(`Gemini's plan broke ${dropped} scheduling rule${dropped === 1 ? "" : "s"}`);
  }
  const unscheduled = unscheduledFor(tasks, kept, now);
  const summary = raw.summary || "Plan generated by Gemini within your free time.";
  return { blocks: kept, unscheduled, summary, source: "gemini", model: getGeminiStatus().lastModel };
}

/** Gemini when a key is set; otherwise (or on any failure) the offline constraint planner. */
export async function planWithFallback(tasks: Task[], prefs: Prefs, now = Date.now()): Promise<PlanDraft> {
  if (!prefs.geminiKey) return generateRulePlan(tasks, prefs, now);
  try {
    return await generatePlanAI(tasks, prefs, now);
  } catch (e) {
    const note = e instanceof QuotaError ? e.message : `${e instanceof AIError ? e.message : "Unexpected error"} — used the offline planner instead.`;
    return { ...generateRulePlan(tasks, prefs, now), note };
  }
}

// ---------- explanations ----------

const EXPLAIN_SCHEMA: Schema = { type: "OBJECT", properties: { explanation: { type: "STRING" } }, required: ["explanation"] };

/** Friendlier wording for a rule-based fit verdict. The verdict itself is never changed. Returns null offline. */
export async function explainFit(result: FitResult, prefs: Prefs, now = Date.now()): Promise<string | null> {
  if (!prefs.geminiKey) return null;
  try {
    return await callGemini({
      key: prefs.geminiKey,
      models: modelChain(prefs),
      system: "You explain workload decisions for Planova, a supportive academic planner. Use only the facts given. Do not change the verdict, do not invent numbers, max 2 short sentences, warm and practical, no medical language.",
      prompt: JSON.stringify({
        now: describeNow(now),
        commitment: result.title,
        hoursNeeded: fmtHours(result.hours),
        deadline: toLocalInput(new Date(result.deadline)),
        verdict: result.verdict,
        facts: result.reason,
        bestWindow: result.bestWindow ?? null,
      }),
      schema: EXPLAIN_SCHEMA,
      validate: (v) => (isObj(v) && isStr(v.explanation) && v.explanation.trim() ? v.explanation.trim().slice(0, 400) : null),
    });
  } catch {
    return null;
  }
}

const PARSE_SCHEMA: Schema = {
  type: "OBJECT",
  properties: { title: { type: "STRING" }, hours: { type: "NUMBER", nullable: true }, deadline: { type: "STRING", nullable: true } },
  required: ["title", "hours", "deadline"],
};

/** Extract {title, hours, deadline} from free text when the offline parser can't find an estimate. */
export async function parseCommitmentAI(text: string, prefs: Prefs, now = Date.now()): Promise<{ title: string; hours: number | null; deadline: number | null } | null> {
  if (!prefs.geminiKey) return null;
  try {
    return await callGemini({
      key: prefs.geminiKey,
      models: modelChain(prefs),
      system: "Extract a planned commitment from the user's text. hours = estimated effort in hours (null if impossible to infer; you may give a typical estimate for common academic work like 'quiz review' ≈ 1). deadline = local YYYY-MM-DDTHH:mm or null if none mentioned. title = short task name.",
      prompt: JSON.stringify({ now: describeNow(now), text }),
      schema: PARSE_SCHEMA,
      validate: (v) => {
        if (!isObj(v) || !isStr(v.title)) return null;
        const hours = typeof v.hours === "number" && v.hours > 0 && v.hours <= 200 ? v.hours : null;
        const d = localDT(v.deadline);
        const deadline = d && ms(d) > now ? ms(d) : null;
        return { title: v.title.trim() || "New commitment", hours, deadline };
      },
    });
  } catch {
    return null;
  }
}

// ---------- planning assistant ----------

export const ACTION_TYPES = ["add_commitment", "add_task", "update_task", "move_session", "replan", "post_section_deadline", "delete_item", "replace_item"] as const;

export interface RawAction {
  type: (typeof ACTION_TYPES)[number];
  title?: string | null;
  commitmentType?: string | null;
  taskType?: string | null;
  start?: string | null;
  end?: string | null;
  deadline?: string | null;
  estHours?: number | null;
  priority?: string | null;
  progress?: number | null;
  taskId?: string | null;
  blockId?: string | null;
  notes?: string | null;
  sectionIds?: string[] | null;
  deadlineKind?: string | null;
  targetKind?: string | null;
  targetId?: string | null;
}

const str = { type: "STRING", nullable: true };
const num = { type: "NUMBER", nullable: true };
const CHAT_SCHEMA: Schema = {
  type: "OBJECT",
  properties: {
    reply: { type: "STRING" },
    actions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          type: { type: "STRING", enum: [...ACTION_TYPES] },
          title: str,
          commitmentType: { type: "STRING", nullable: true, enum: ["Work", "Meeting", "Class session", "Event"] },
          taskType: str,
          start: str,
          end: str,
          deadline: str,
          estHours: num,
          priority: { type: "STRING", nullable: true, enum: ["High", "Medium", "Low"] },
          progress: num,
          taskId: str,
          blockId: str,
          notes: str,
          sectionIds: { type: "ARRAY", nullable: true, items: { type: "STRING" } },
          deadlineKind: { type: "STRING", nullable: true, enum: ["exam", "quiz", "assignment", "project"] },
          targetKind: { type: "STRING", nullable: true, enum: ["task", "commitment", "session", "section_deadline"] },
          targetId: str,
        },
        required: ["type"],
      },
    },
  },
  required: ["reply", "actions"],
};

const CHAT_SYSTEM = `You are the Planova Assistant, a calm, workload-aware planning helper for QCU students and professors.
You receive a JSON context with the user's tasks, fixed commitments, availability, per-day load, conflicts and approved plan sessions, then the conversation.

Answer questions using ONLY numbers and facts from the context (never invent tasks, hours or times). Explain plan decisions using session "reason" fields and the planner's rules: earliest deadline first, then priority; 30–90 minute sessions; breaks between sessions; at most 3h of one task per day unless urgent; fixed commitments are never moved.

You may PROPOSE changes as actions. Actions are previews: the user must press Apply. Never say a change is done — say "Here's a preview" / "I can…".
Action types:
- add_commitment: a fixed event (work shift, meeting, class, personal event). Needs title, commitmentType (Work|Meeting|Class session|Event), start, end.
  Interpret vague times sensibly ("night" ≈ 18:00–23:00, "evening" ≈ 18:00–21:00, "afternoon" ≈ 13:00–17:00, "morning" ≈ 08:00–12:00). Weekdays mean the next occurrence (today counts).
- add_task: flexible work with a deadline. Needs title, deadline, estHours, priority, taskType.
- update_task: change an existing task. Needs taskId plus any of deadline, estHours, priority, progress (0–100).
- move_session: move one approved plan session. Needs blockId and new start (duration stays).
- replan: rebuild the plan from now around everything unfinished.
- delete_item: remove ONE existing item. Needs targetKind (task|commitment|session|section_deadline) and targetId from context.items.
- replace_item: change ONE existing item. Needs targetKind + targetId, plus the new values: title, commitmentType/taskType, start, end, notes, deadlineKind;
  for a session, taskId switches it to another task and/or start moves it. "Replace my 3pm meeting with a gala 6–11pm" = replace_item on that meeting with title "Gala", commitmentType "Event", new start/end.
- post_section_deadline (role Professor ONLY, never for students): sectionIds (ids from context.sections), title, deadlineKind (exam|quiz|assignment|project), start, optional end, notes.
  "all my sections" = every id in context.sections. Put remarks such as "be ready" into notes.

Identifying items: match by name, date and time using context.items. If more than one item matches, list them (numbered, with day and time) and ask which — return no actions. If nothing matches, say so. Never guess.
Sections: match names/codes exactly; if the user's text is only close (e.g. "sbit-3O" vs "BSIT 3A"), ask "Did you mean BSIT 3A?" and return no actions.
Dates/times: if a date or time is missing ("upcoming exam at 8am"), ask "Which date?" (or which time) and return no actions. If the time is already past (compare with now), say so and ask for another time.
Roster questions (professors): answer from context.roster — counts only (unique students, by year level, per section, pending requests). List student names only when the user explicitly asks for the roster or names. You have no access to students' tasks, schedules or wellness data; never claim otherwise.
Section deadlines may only be changed by their own professor; context.items only lists the ones you may change.
The user may write in English or Taglish (e.g. "tanggalin" = remove, "palitan … ng …" = replace … with …, "bukas" = tomorrow). Reply in the user's language style.
All times are local "YYYY-MM-DDTHH:mm". Use exact ids from the context. If essential details are missing (e.g. no time for an event), ask one short question and return no actions.
Keep replies under 110 words, friendly and practical, plain text (simple "• " bullets allowed). No medical or diagnostic language.`;

/** One assistant turn from Gemini. Structural validation only; ids/times are checked by the caller. */
export async function assistantChat(key: string, models: string[], context: unknown, history: { role: "user" | "assistant"; text: string }[], message: string) {
  return callGemini({
    key,
    models,
    system: CHAT_SYSTEM,
    prompt: JSON.stringify({ context, conversation: history.slice(-8), message }),
    schema: CHAT_SCHEMA,
    validate: (v) => {
      if (!isObj(v) || !isStr(v.reply) || !Array.isArray(v.actions)) return null;
      const actions = v.actions
        .filter(isObj)
        .filter((a) => ACTION_TYPES.includes(a.type as RawAction["type"]))
        .slice(0, 5) as unknown as RawAction[];
      return { reply: v.reply.trim().slice(0, 1200), actions };
    },
  });
}
