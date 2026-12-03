import { useSyncExternalStore } from "react";
import type { Prefs } from "../types";

/**
 * Which Gemini models to try, in what order, and which ones have hit their limit.
 * Model IDs come from the live models list endpoint (listModels) — nothing here
 * assumes a particular model exists. Limit state is kept per model in localStorage
 * so a model that ran out today is skipped until its quota resets.
 */

export const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

/** Used only until the user picks models in Settings. 404s fall through to the next one. */
export const DEFAULT_CHAIN = ["gemini-flash-latest", "gemini-2.5-flash"];

export interface ModelInfo {
  id: string; // e.g. "gemini-2.5-flash" (the "models/" prefix removed)
  displayName: string;
  inputTokenLimit?: number;
}

interface LimitInfo {
  until: number; // epoch ms
  daily: boolean;
}

interface Status {
  lastModel?: string;
  lastAt?: number;
  limits: Record<string, LimitInfo>;
  models: ModelInfo[]; // last fetched list
}

const KEY = "planova.gemini";
let status: Status = load();
const listeners = new Set<() => void>();

function load(): Status {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    // Daily limits saved by an older build may be off by an hour; snap them to the true Pacific midnight.
    const limits: Record<string, LimitInfo> = {};
    for (const [model, l] of Object.entries((raw.limits ?? {}) as Record<string, LimitInfo>)) {
      limits[model] = l.daily ? { ...l, until: nextPacificMidnight(l.until - 2 * 3_600_000) } : l;
    }
    return { limits, models: raw.models ?? [], lastModel: raw.lastModel, lastAt: raw.lastAt };
  } catch {
    return { limits: {}, models: [] };
  }
}

function save(next: Status) {
  status = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  listeners.forEach((l) => l());
}

export const getGeminiStatus = () => status;

export function useGeminiStatus(): Status {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getGeminiStatus,
    getGeminiStatus,
  );
}

/** Primary model first, then the user's fallbacks; duplicates removed. */
export function modelChain(prefs: Pick<Prefs, "geminiModel" | "geminiFallbacks">): string[] {
  const chain = [prefs.geminiModel?.trim() || "", ...(prefs.geminiFallbacks ?? [])].map((m) => m.trim()).filter(Boolean);
  const list = chain.length ? chain : DEFAULT_CHAIN;
  return [...new Set(list)];
}

export function limitFor(model: string, now = Date.now()): LimitInfo | null {
  const l = status.limits[model];
  return l && l.until > now ? l : null;
}

export const isLimited = (model: string, now = Date.now()) => Boolean(limitFor(model, now));

export function markUsed(model: string) {
  save({ ...status, lastModel: model, lastAt: Date.now() });
}

export function markLimited(model: string, info: LimitInfo) {
  save({ ...status, limits: { ...status.limits, [model]: info } });
}

export function clearLimits() {
  save({ ...status, limits: {} });
}

// `var` on purpose: load() runs at module start (above), before a `let`/`const` here would be initialised.
// eslint-disable-next-line no-var
var pacificFormat: Intl.DateTimeFormat | undefined;

/** Pacific wall-clock fields for an instant (Intl handles PST/PDT). */
function pacificWallClock(t: number) {
  pacificFormat ??= new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const parts = pacificFormat.formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour") % 24, min: get("minute"), s: get("second") };
}

/** UTC offset of Los Angeles at instant t, in ms (−8h in PST, −7h in PDT). */
function pacificOffset(t: number) {
  const w = pacificWallClock(t);
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.h, w.min, w.s);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/**
 * The next 00:00 in America/Los_Angeles as an absolute instant — when Gemini free-tier
 * daily quotas reset. Built from LA's calendar date + Intl's real offset for that moment,
 * so it is correct across DST changes (e.g. 4:00 PM Manila in winter, 3:00 PM in summer).
 */
export function nextPacificMidnight(now = Date.now()) {
  const w = pacificWallClock(now);
  const wallMidnight = Date.UTC(w.y, w.m - 1, w.d + 1, 0, 0, 0); // tomorrow 00:00 LA, expressed as if it were UTC
  let instant = wallMidnight - pacificOffset(wallMidnight);
  instant = wallMidnight - pacificOffset(instant); // re-check the offset at the result itself (DST edge days)
  return instant;
}

/** Gemini free-tier daily quotas reset at midnight Pacific time. */
export function msUntilPacificMidnight(now = Date.now()) {
  return Math.max(60_000, nextPacificMidnight(now) - now);
}

/**
 * Read a 429 / RESOURCE_EXHAUSTED body: per-day quotas block the model until the
 * Pacific-midnight reset; per-minute limits only for the suggested retry delay.
 */
export function limitFromError(body: unknown, now = Date.now()): LimitInfo {
  const err = (body as { error?: { message?: string; details?: Record<string, unknown>[] } })?.error;
  const details = err?.details ?? [];
  const text = JSON.stringify(details) + " " + (err?.message ?? "");
  const daily = /per ?day|PerDay|daily/i.test(text);
  const retry = details.find((d) => String(d["@type"] ?? "").includes("RetryInfo"))?.retryDelay;
  const retryMs = typeof retry === "string" && /^\d+(\.\d+)?s$/.test(retry) ? parseFloat(retry) * 1000 : null;
  if (daily) return { until: now + msUntilPacificMidnight(now), daily: true };
  if (retryMs) return { until: now + Math.max(retryMs, 10_000), daily: false };
  return { until: now + 10 * 60_000, daily: false };
}

/** Live list of models this key can use for generateContent (text models only). */
export async function listModels(key: string): Promise<ModelInfo[]> {
  const out: ModelInfo[] = [];
  let pageToken = "";
  for (let page = 0; page < 5; page++) {
    const res = await fetch(`${ENDPOINT}?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`, { headers: { "x-goog-api-key": key } });
    if (!res.ok) {
      if (res.status === 400 || res.status === 401 || res.status === 403) throw new Error("Gemini rejected the API key.");
      throw new Error(`Couldn’t load models (error ${res.status}).`);
    }
    const data = await res.json();
    for (const m of data.models ?? []) {
      const methods: string[] = m.supportedGenerationMethods ?? [];
      const id = String(m.name ?? "").replace(/^models\//, "");
      if (!id || !methods.includes("generateContent")) continue;
      if (/embedding|aqa|imagen|veo|tts|image-generation|native-audio|-live|learnlm/i.test(id)) continue;
      out.push({ id, displayName: m.displayName ?? id, inputTokenLimit: m.inputTokenLimit });
    }
    pageToken = data.nextPageToken ?? "";
    if (!pageToken) break;
  }
  // Newest-looking first, "flash"/"lite" (cheaper, higher free limits) ahead of "pro".
  const rank = (id: string) => (/flash-lite/.test(id) ? 1 : /flash/.test(id) ? 0 : /pro/.test(id) ? 2 : 3);
  out.sort((a, b) => rank(a.id) - rank(b.id) || b.id.localeCompare(a.id, undefined, { numeric: true }));
  save({ ...status, models: out });
  return out;
}

export function modelLabel(id?: string) {
  if (!id) return "";
  return status.models.find((m) => m.id === id)?.displayName ?? id;
}
