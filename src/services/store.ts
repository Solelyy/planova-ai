import { useMemo, useSyncExternalStore } from "react";
import { CLOUD } from "./firebaseConfig";
import type { DeadlineKind, FocusLogEntry, FocusTimer, FollowUpRequest, FollowUpStatus, Membership, Plan, PlanBlock, PlanSource, PostedDeadline, Prefs, Role, Section, Task, User, WellnessCheck } from "../types";

/**
 * Local-first app state. Everything lives in localStorage so the app runs with
 * no keys; Firebase (Step 8) will mirror this when configured.
 */

const STORAGE_KEY = "planova.state.v1";
const STATE_VERSION = 1;

export interface PendingGoogle {
  email: string;
  name: string;
}

export interface State {
  version: number;
  users: User[];
  sessionUserId: string | null;
  pendingGoogle: PendingGoogle | null;
  tasks: Task[];
  prefs: Record<string, Prefs>;
  plans: Record<string, Plan>;
  sections: Section[];
  memberships: Membership[];
  postedDeadlines: PostedDeadline[];
  wellnessChecks: WellnessCheck[];
  followUpRequests: FollowUpRequest[];
  focusTimers: Record<string, FocusTimer>;
  focusLog: FocusLogEntry[];
  seedLevel?: number; // which demo top-ups this browser has received
}

export const DEMO_PASSWORD = "demo1234";

export const DEFAULT_PREFS: Prefs = {
  geminiKey: "",
  geminiModel: "",
  geminiFallbacks: [],
  notifications: true,
  workingDays: [1, 2, 3, 4, 5, 6],
  workStart: "08:00",
  workEnd: "19:00",
  breakMinutes: 30,
  classroomStatus: "disconnected",
  guardSound: true,
  guardVolume: 80,
  guardDemoVolume: 100,
};

// ---------- helpers ----------

export const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const pad = (n: number) => n.toString().padStart(2, "0");

/** Local "YYYY-MM-DDTHH:mm" string (the format of <input type="datetime-local">). */
export function toLocalInput(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function daysFromNow(days: number, hours: number, minutes = 0) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hours, minutes, 0, 0);
  return toLocalInput(d);
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function initials(name: string) {
  return (
    name
      .replace(/^(prof\.|dr\.|mr\.|ms\.|mrs\.)\s*/i, "")
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => part[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "?"
  );
}

export function userDetail(user: User) {
  if (user.role === "Student") return user.section || user.program || "Student";
  if (user.role === "Professor") return user.department || "Faculty";
  return user.office || "QCU Guidance";
}

// ---------- seed ----------

function seed(): State {
  const now = new Date().toISOString();
  const student: User = {
    id: "demo-student",
    name: "Mika Reyes",
    email: "mika.reyes@qcu.edu.ph",
    password: DEMO_PASSWORD,
    role: "Student",
    provider: "password",
    profileComplete: true,
    program: "BS Information Technology",
    yearLevel: "3rd Year",
    section: "BSIT 3A",
    createdAt: now,
  };
  const professor: User = {
    id: "demo-professor",
    name: "Prof. Carlo Santos",
    email: "carlo.santos@qcu.edu.ph",
    password: DEMO_PASSWORD,
    role: "Professor",
    provider: "password",
    profileComplete: true,
    department: "College of Computer Studies",
    handledSections: "BSIT 3A, BSCS 2B",
    createdAt: now,
  };
  const guidance: User = {
    id: "demo-guidance",
    name: "Ana Villanueva",
    email: "ana.villanueva@qcu.edu.ph",
    password: DEMO_PASSWORD,
    role: "Guidance",
    provider: "password",
    profileComplete: true,
    office: "QCU Guidance Office",
    position: "Guidance Counselor",
    createdAt: now,
  };
  const task = (ownerId: string, t: Omit<Task, "id" | "ownerId" | "createdAt" | "updatedAt" | "source">): Task => ({
    id: uid(),
    ownerId,
    source: "manual",
    createdAt: now,
    updatedAt: now,
    ...t,
  });
  return {
    version: STATE_VERSION,
    sessionUserId: null,
    pendingGoogle: null,
    tasks: [
      task(student.id, { title: "Capstone Chapter 3", type: "Project", deadline: daysFromNow(0, 23, 59), estHours: 6, priority: "High", progress: 75 }),
      task(student.id, { title: "Data Structures exam", type: "Exam", deadline: daysFromNow(2, 9), estHours: 5, priority: "High", progress: 40 }),
      task(student.id, { title: "UI prototype revisions", type: "Assignment", deadline: daysFromNow(4, 17), estHours: 4, priority: "Medium", progress: 20 }),
      task(student.id, { title: "Part-time shift", type: "Work", deadline: daysFromNow(5, 14), estHours: 6, priority: "Medium", progress: 0 }),
      task(professor.id, { title: "Grade Web Systems projects", type: "Grading", deadline: daysFromNow(0, 23, 59), estHours: 5, priority: "High", progress: 75 }),
      task(professor.id, { title: "Prepare Database lecture", type: "Class prep", deadline: daysFromNow(2, 8), estHours: 3, priority: "Medium", progress: 40 }),
      task(professor.id, { title: "Post midterm rubric", type: "Class prep", deadline: daysFromNow(4, 17), estHours: 2, priority: "Low", progress: 10 }),
      task(professor.id, { title: "BSIT 3A · IT Capstone class", type: "Class session", deadline: daysFromNow(1, 10), estHours: 3, priority: "High", progress: 0 }),
    ],
    plans: {},
    ...seedClasses(),
    seedLevel: SEED_LEVEL,
    wellnessChecks: [],
    followUpRequests: seedFollowUps(),
    focusTimers: {},
    focusLog: [],
    users: [student, professor, guidance, ...demoClassmates(now)],
    prefs: {
      [student.id]: { ...DEFAULT_PREFS },
      [professor.id]: { ...DEFAULT_PREFS, workingDays: [1, 2, 3, 4, 5], workEnd: "18:00" },
      [guidance.id]: { ...DEFAULT_PREFS, workingDays: [1, 2, 3, 4, 5], workEnd: "17:00" },
    },
  };
}

// ---------- class seed ----------

export const DEMO_SECTION_CODE = "QCU3A7";

const SEED_LEVEL = 2;
/** Memberships first introduced by seed level 2 — the only ones the top-up may add. */
const LEVEL2_MEMBERSHIPS = new Set(["demo-m4", "demo-m5", "demo-m6", "demo-m7", "demo-m8", "demo-m9", "demo-m10", "demo-m11"]);
const BSIT = "BS Information Technology";
const BSCS = "BS Computer Science";

/** Demo students with mixed year levels (one has no year set, one is in both sections). */
function demoClassmates(now: string): User[] {
  const mk = (id: string, name: string, email: string, section: string, program: string, yearLevel?: string): User => ({
    id, name, email, password: DEMO_PASSWORD, role: "Student", provider: "password", profileComplete: true, program, section, yearLevel, createdAt: now,
  });
  return [
    mk("demo-juan", "Juan Luna", "juan.luna@qcu.edu.ph", "BSIT 3A", BSIT, "3rd Year"),
    mk("demo-janelle", "Janelle Cruz", "janelle.cruz@qcu.edu.ph", "BSIT 3A", BSIT, "3rd Year"),
    mk("demo-paolo", "Paolo Garcia", "paolo.garcia@qcu.edu.ph", "BSCS 2B", BSCS, "2nd Year"),
    mk("demo-kyle", "Kyle Mendoza", "kyle.mendoza@qcu.edu.ph", "BSIT 3A", BSIT, "3rd Year"),
    mk("demo-rica", "Rica Dizon", "rica.dizon@qcu.edu.ph", "BSIT 4A", BSIT, "4th Year"),
    mk("demo-sam", "Sam Cruz", "sam.cruz@qcu.edu.ph", "BSIT 3A", BSIT),
    mk("demo-nina", "Nina Ramos", "nina.ramos@qcu.edu.ph", "BSCS 2B", BSCS, "2nd Year"),
    mk("demo-bea", "Bea Santos", "bea.santos@qcu.edu.ph", "BSCS 2B", BSCS, "2nd Year"),
    mk("demo-miguel", "Miguel Tan", "miguel.tan@qcu.edu.ph", "BSCS 1A", BSCS, "1st Year"),
    mk("demo-lara", "Lara Gomez", "lara.gomez@qcu.edu.ph", "BSCS 2B", BSCS, "2nd Year"),
  ];
}

/** Demo queue for the Guidance account (consented follow-ups from demo classmates). */
function seedFollowUps(): FollowUpRequest[] {
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  return [
    { id: "demo-f1", checkId: "demo-c1", userId: "demo-janelle", name: "Janelle Cruz", role: "Student", program: "BS Information Technology · BSIT 3A", summary: "Feeling stretched between capstone work and family responsibilities.", createdAt: at(0), status: "New", updatedAt: at(0) },
    { id: "demo-f2", checkId: "demo-c2", userId: "demo-paolo", name: "Paolo Garcia", role: "Student", program: "BS Computer Science · BSCS 2B", summary: "Sleep has been limited during midterm week.", createdAt: at(2), status: "Contacted", updatedAt: at(1) },
  ];
}

function seedClasses(): Pick<State, "sections" | "memberships" | "postedDeadlines"> {
  const now = new Date().toISOString();
  const s1: Section = { id: "demo-section-3a", ownerId: "demo-professor", name: "BSIT 3A", subject: "IT Capstone", code: DEMO_SECTION_CODE, createdAt: now };
  const s2: Section = { id: "demo-section-2b", ownerId: "demo-professor", name: "BSCS 2B", subject: "Database Systems", code: "DBS2B9", createdAt: now };
  const member = (id: string, sectionId: string, studentId: string, status: Membership["status"]): Membership => ({ id, sectionId, studentId, status, requestedAt: now, decidedAt: status === "pending" ? undefined : now });
  return {
    sections: [s1, s2],
    memberships: [
      member("demo-m1", s1.id, "demo-janelle", "accepted"),
      member("demo-m2", s1.id, "demo-juan", "pending"),
      member("demo-m3", s2.id, "demo-paolo", "accepted"),
      member("demo-m4", s1.id, "demo-kyle", "accepted"),
      member("demo-m5", s1.id, "demo-rica", "accepted"),
      member("demo-m6", s1.id, "demo-sam", "accepted"),
      member("demo-m7", s1.id, "demo-nina", "accepted"),
      member("demo-m8", s2.id, "demo-nina", "accepted"),
      member("demo-m9", s2.id, "demo-bea", "accepted"),
      member("demo-m10", s2.id, "demo-miguel", "accepted"),
      member("demo-m11", s2.id, "demo-lara", "pending"),
    ],
    postedDeadlines: [
      { id: "demo-d1", sectionId: s1.id, title: "Capstone Chapter 4 draft", due: daysFromNow(6, 23, 59), notes: "Upload the PDF to the class drive. Include the updated ERD.", createdAt: now },
      { id: "demo-d2", sectionId: s2.id, title: "ERD activity", due: daysFromNow(3, 17), createdAt: now },
    ],
  };
}

// ---------- persistence ----------

/** Fill in anything added after this browser's data was first created (keeps existing data). */
function migrate(parsed: State): State {
  const next = { ...parsed, plans: parsed.plans ?? {} };
  if (!Array.isArray(parsed.sections)) {
    const classes = seedClasses();
    const known = new Set(parsed.users.map((u) => u.id));
    next.sections = classes.sections;
    next.memberships = classes.memberships;
    next.postedDeadlines = classes.postedDeadlines;
    next.users = [...parsed.users, ...demoClassmates(new Date().toISOString()).filter((u) => !known.has(u.id))];
  }
  if (!Array.isArray(parsed.wellnessChecks)) next.wellnessChecks = [];
  if (!Array.isArray(parsed.followUpRequests)) next.followUpRequests = seedFollowUps();
  if (!parsed.focusTimers) next.focusTimers = {};
  if (!Array.isArray(parsed.focusLog)) next.focusLog = [];
  // One-time top-up (seed level 2): more demo students with mixed year levels. Runs once per browser,
  // so students a professor removes later don't come back; skips sections that were deleted.
  if ((next.seedLevel ?? 1) < SEED_LEVEL) {
    const known = new Set(next.users.map((u) => u.id));
    next.users = [...next.users, ...demoClassmates(new Date().toISOString()).filter((u) => !known.has(u.id))];
    const sectionIds = new Set(next.sections.map((x) => x.id));
    const pairs = new Set(next.memberships.map((m) => `${m.sectionId}|${m.studentId}`));
    const extra = seedClasses().memberships.filter((m) => LEVEL2_MEMBERSHIPS.has(m.id) && sectionIds.has(m.sectionId) && !pairs.has(`${m.sectionId}|${m.studentId}`) && !next.memberships.some((x) => x.id === m.id));
    next.memberships = [...next.memberships, ...extra];
    next.seedLevel = SEED_LEVEL;
  }
  return next;
}

// ---------- cloud mode (Firebase) ----------
// In cloud mode the shared data (profiles, tasks, sections, …) comes from Firestore listeners
// (services/cloud.ts). Only device-local things are kept in localStorage: the focus timer/log and
// device preferences such as the Gemini key, which never leaves this browser.

const DEVICE_KEY = "planova.device.v1";
export const DEVICE_PREF_KEYS = ["geminiKey", "geminiModel", "geminiFallbacks", "guardSound", "guardVolume", "guardDemoVolume"] as const;

function emptyState(): State {
  return {
    version: STATE_VERSION, users: [], sessionUserId: null, pendingGoogle: null, tasks: [], prefs: {}, plans: {},
    sections: [], memberships: [], postedDeadlines: [], wellnessChecks: [], followUpRequests: [], focusTimers: {}, focusLog: [], seedLevel: SEED_LEVEL,
  };
}

interface DeviceCache {
  focusTimers: State["focusTimers"];
  focusLog: State["focusLog"];
  devicePrefs: Record<string, Partial<Prefs>>;
}

function loadDevice(): DeviceCache {
  try {
    const raw = JSON.parse(localStorage.getItem(DEVICE_KEY) ?? "{}");
    return { focusTimers: raw.focusTimers ?? {}, focusLog: raw.focusLog ?? [], devicePrefs: raw.devicePrefs ?? {} };
  } catch {
    return { focusTimers: {}, focusLog: [], devicePrefs: {} };
  }
}

const pickDevicePrefs = (p: Partial<Prefs> = {}) => Object.fromEntries(DEVICE_PREF_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) as Partial<Prefs>;

function load(): State {
  if (CLOUD) {
    const d = loadDevice();
    return { ...emptyState(), focusTimers: d.focusTimers, focusLog: d.focusLog, prefs: d.devicePrefs as Record<string, Prefs> };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as State;
      if (parsed && parsed.version === STATE_VERSION && Array.isArray(parsed.users)) return migrate(parsed);
    }
  } catch {
    // corrupted or unavailable storage → start fresh
  }
  return seed();
}

let state: State = load();
const listeners = new Set<() => void>();

function persist() {
  try {
    if (CLOUD) {
      const devicePrefs = Object.fromEntries(Object.entries(state.prefs).map(([uid, p]) => [uid, pickDevicePrefs(p)]));
      localStorage.setItem(DEVICE_KEY, JSON.stringify({ focusTimers: state.focusTimers, focusLog: state.focusLog.slice(-500), devicePrefs }));
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage full or blocked: keep working in memory
  }
}

function setState(updater: (s: State) => State) {
  state = updater(state);
  persist();
  listeners.forEach((l) => l());
}

export const getState = () => state;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For the cloud sync engine: observe every state change. */
export const subscribeStore = subscribe;

/** Cloud sync: apply data that arrived from Firestore (the sync engine already knows it, so it isn't pushed back). */
export function applyRemote(updater: (s: State) => State) {
  setState(updater);
}

/** Cloud sign-in finished: the profile came from users/{uid}; device prefs stay local. */
export function cloudSignedIn(user: User, cloudPrefs: Partial<Prefs>) {
  setState((s) => ({
    ...s,
    users: [...s.users.filter((u) => u.id !== user.id), user],
    sessionUserId: user.id,
    pendingGoogle: null,
    prefs: { ...s.prefs, [user.id]: { ...DEFAULT_PREFS, ...cloudPrefs, ...pickDevicePrefs(s.prefs[user.id]) } },
  }));
}

/** Cloud sign-out: drop every synced record from memory (device-local timer/prefs stay). */
export function cloudSignedOut() {
  setState((s) => ({ ...emptyState(), focusTimers: s.focusTimers, focusLog: s.focusLog, prefs: Object.fromEntries(Object.entries(s.prefs).map(([uid, p]) => [uid, pickDevicePrefs(p)])) as Record<string, Prefs> }));
}

export function setPendingGoogle(pending: PendingGoogle | null) {
  setState((s) => ({ ...s, pendingGoogle: pending }));
}

// Keep multiple tabs in sync (local mode; Firestore listeners do this in cloud mode).
if (typeof window !== "undefined" && !CLOUD) {
  window.addEventListener("storage", (e) => {
    if (e.key !== STORAGE_KEY) return;
    state = load();
    listeners.forEach((l) => l());
  });
}

// ---------- hooks ----------

export function useAppState() {
  return useSyncExternalStore(subscribe, getState, getState);
}

export function useCurrentUser(): User | null {
  const s = useAppState();
  return useMemo(() => s.users.find((u) => u.id === s.sessionUserId) ?? null, [s.users, s.sessionUserId]);
}

export function useMyTasks(): Task[] {
  const s = useAppState();
  return useMemo(
    () =>
      s.tasks
        .filter((t) => t.ownerId === s.sessionUserId)
        .sort((a, b) => a.deadline.localeCompare(b.deadline)),
    [s.tasks, s.sessionUserId],
  );
}

export function usePrefs(): Prefs {
  const s = useAppState();
  return useMemo(() => ({ ...DEFAULT_PREFS, ...(s.prefs[s.sessionUserId ?? ""] ?? {}) }), [s.prefs, s.sessionUserId]);
}

// ---------- auth ----------

type Result = { ok: boolean; error?: string };

export function login(email: string, password: string): Result {
  const user = state.users.find((u) => u.email === normalizeEmail(email));
  if (!user) return { ok: false, error: "No Planova account uses that email." };
  if (user.provider === "google" && !user.password) return { ok: false, error: "This account uses Google sign-in. Use Continue with Google." };
  if (user.password !== password) return { ok: false, error: "Incorrect password." };
  setState((s) => ({ ...s, sessionUserId: user.id, pendingGoogle: null }));
  return { ok: true };
}

export function loginDemo(role: Role) {
  const id = role === "Student" ? "demo-student" : role === "Professor" ? "demo-professor" : "demo-guidance";
  if (!state.users.some((u) => u.id === id)) {
    // demo account removed somehow → restore seeds without touching other data
    const seeded = seed();
    setState((s) => ({ ...s, users: [...s.users, seeded.users.find((u) => u.id === id)!], prefs: { ...seeded.prefs, ...s.prefs } }));
  }
  setState((s) => ({ ...s, sessionUserId: id, pendingGoogle: null }));
}

export interface SignupInput {
  name: string;
  email: string;
  password: string;
  role: Role;
  program: string;
  section: string;
}

function roleFields(role: Role, program: string, section: string): Partial<User> {
  if (role === "Professor") return { department: program, handledSections: section };
  return { program, section };
}

export function signup(input: SignupInput): Result {
  const email = normalizeEmail(input.email);
  if (input.role === "Guidance") return { ok: false, error: "Guidance accounts are provided by the university." };
  if (!input.name.trim()) return { ok: false, error: "Enter your full name." };
  if (!/^\S+@\S+\.\S+$/.test(email)) return { ok: false, error: "Enter a valid email address." };
  if (input.password.length < 8) return { ok: false, error: "Password must be at least 8 characters." };
  if (state.users.some((u) => u.email === email)) return { ok: false, error: "An account with this email already exists. Log in instead." };
  const user: User = {
    id: uid(),
    name: input.name.trim(),
    email,
    password: input.password,
    role: input.role,
    provider: "password",
    profileComplete: true,
    createdAt: new Date().toISOString(),
    ...roleFields(input.role, input.program.trim(), input.section.trim()),
  };
  setState((s) => ({ ...s, users: [...s.users, user], sessionUserId: user.id, prefs: { ...s.prefs, [user.id]: { ...DEFAULT_PREFS } } }));
  return { ok: true };
}

/**
 * Google sign-in. Existing account → logged in with its stored role.
 * New account → held as pending until "Complete your profile" is submitted.
 */
export function googleSignIn(email: string, name: string): { status: "signed-in" | "needs-profile" | "error"; error?: string } {
  const normalized = normalizeEmail(email);
  if (!/^\S+@\S+\.\S+$/.test(normalized)) return { status: "error", error: "Enter a valid Google email." };
  const existing = state.users.find((u) => u.email === normalized);
  if (existing) {
    setState((s) => ({ ...s, sessionUserId: existing.id, pendingGoogle: null }));
    return { status: "signed-in" };
  }
  setState((s) => ({ ...s, pendingGoogle: { email: normalized, name: name.trim() } }));
  return { status: "needs-profile" };
}

export function completeGoogleProfile(input: { name: string; role: Role; program: string; section: string }): Result {
  const pending = state.pendingGoogle;
  if (!pending) return { ok: false, error: "Your Google session expired. Please try again." };
  if (input.role === "Guidance") return { ok: false, error: "Guidance accounts are provided by the university." };
  if (!input.name.trim()) return { ok: false, error: "Enter your full name." };
  const user: User = {
    id: uid(),
    name: input.name.trim(),
    email: pending.email,
    role: input.role,
    provider: "google",
    profileComplete: true,
    createdAt: new Date().toISOString(),
    ...roleFields(input.role, input.program.trim(), input.section.trim()),
  };
  setState((s) => ({ ...s, users: [...s.users, user], sessionUserId: user.id, pendingGoogle: null, prefs: { ...s.prefs, [user.id]: { ...DEFAULT_PREFS } } }));
  return { ok: true };
}

export function cancelPendingGoogle() {
  setState((s) => ({ ...s, pendingGoogle: null }));
}

export function logout() {
  setState((s) => ({ ...s, sessionUserId: null, pendingGoogle: null }));
}

// ---------- profile ----------

/** Role, email, provider and id are never editable from the client. */
export function updateProfile(patch: Partial<User>) {
  const { role, email, id, provider, password, createdAt, ...safe } = patch;
  setState((s) => ({ ...s, users: s.users.map((u) => (u.id === s.sessionUserId ? { ...u, ...safe } : u)) }));
}

// ---------- prefs ----------

export function updatePrefs(patch: Partial<Prefs>) {
  setState((s) => {
    const id = s.sessionUserId;
    if (!id) return s;
    return { ...s, prefs: { ...s.prefs, [id]: { ...DEFAULT_PREFS, ...(s.prefs[id] ?? {}), ...patch } } };
  });
}

// ---------- tasks ----------

export type TaskInput = Pick<Task, "title" | "type" | "deadline" | "estHours" | "priority" | "progress"> &
  Partial<Pick<Task, "notes" | "source" | "externalId">>;

export function validateTask(input: TaskInput): string | null {
  if (!input.title.trim()) return "Give the task a title.";
  if (!input.deadline || Number.isNaN(new Date(input.deadline).getTime())) return "Pick a valid deadline.";
  if (!(input.estHours > 0) || input.estHours > 200) return "Estimated hours must be between 0.25 and 200.";
  if (!(input.progress >= 0 && input.progress <= 100)) return "Progress must be between 0 and 100%.";
  return null;
}

const clampProgress = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

export function addTask(input: TaskInput): Task | null {
  const id = state.sessionUserId;
  if (!id) return null;
  const now = new Date().toISOString();
  if (input.externalId) {
    const existing = state.tasks.find((t) => t.ownerId === id && t.externalId === input.externalId);
    if (existing) return existing; // e.g. "Add to my plan" twice → no duplicate
  }
  const task: Task = { source: "manual", ...input, title: input.title.trim(), progress: clampProgress(input.progress), id: uid(), ownerId: id, createdAt: now, updatedAt: now };
  setState((s) => ({ ...s, tasks: [...s.tasks, task] }));
  return task;
}

export function updateTask(taskId: string, patch: Partial<TaskInput>) {
  setState((s) => ({
    ...s,
    tasks: s.tasks.map((t) =>
      t.id === taskId && t.ownerId === s.sessionUserId
        ? { ...t, ...patch, ...(patch.progress !== undefined ? { progress: clampProgress(patch.progress) } : {}), updatedAt: new Date().toISOString() }
        : t,
    ),
  }));
}

export function deleteTask(taskId: string) {
  setState((s) => {
    const id = s.sessionUserId;
    const plan = id ? s.plans[id] : undefined;
    return {
      ...s,
      tasks: s.tasks.filter((t) => !(t.id === taskId && t.ownerId === id)),
      plans: plan ? { ...s.plans, [id]: { ...plan, blocks: plan.blocks.filter((b) => b.taskId !== taskId) } } : s.plans,
    };
  });
}

/** Checkbox: mark done (100%) or reopen (back to 0% if it was completed). */
export function toggleTaskDone(taskId: string) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  updateTask(taskId, { progress: task.progress >= 100 ? 0 : 100 });
}

/** Insert tasks that don't already exist (matched on externalId). Returns how many were added. */
export function importTasks(inputs: TaskInput[]): number {
  const id = state.sessionUserId;
  if (!id) return 0;
  const existing = new Set(state.tasks.filter((t) => t.ownerId === id && t.externalId).map((t) => t.externalId));
  const fresh = inputs.filter((i) => !i.externalId || !existing.has(i.externalId));
  if (!fresh.length) return 0;
  const now = new Date().toISOString();
  setState((s) => ({
    ...s,
    tasks: [...s.tasks, ...fresh.map((i) => ({ source: "manual" as const, ...i, id: uid(), ownerId: id, createdAt: now, updatedAt: now }))],
  }));
  return fresh.length;
}

// ---------- plans ----------

export function usePlan(): Plan | null {
  const s = useAppState();
  return s.plans[s.sessionUserId ?? ""] ?? null;
}

/**
 * Save an approved plan. Completed past blocks are kept as history; everything
 * from now on (and missed, unfinished past blocks) is replaced by the new blocks.
 */
export function savePlan(blocks: PlanBlock[], source: PlanSource, summary: string) {
  const id = state.sessionUserId;
  if (!id) return;
  const now = toLocalInput(new Date());
  setState((s) => {
    const history = (s.plans[id]?.blocks ?? []).filter((b) => b.done && b.end <= now);
    const fresh = blocks.filter((b) => b.end > now).map((b) => ({ ...b, done: false }));
    const merged = [...history, ...fresh].sort((a, b) => a.start.localeCompare(b.start));
    return { ...s, plans: { ...s.plans, [id]: { ownerId: id, blocks: merged, source, summary, approvedAt: new Date().toISOString() } } };
  });
}

/** Edit one approved plan session (time and/or task). */
export function updatePlanBlock(blockId: string, patch: Partial<Pick<PlanBlock, "taskId" | "title" | "start" | "end" | "reason">>) {
  const id = state.sessionUserId;
  const plan = id ? state.plans[id] : null;
  if (!plan || !plan.blocks.some((b) => b.id === blockId)) return;
  setState((s) => ({ ...s, plans: { ...s.plans, [id]: { ...plan, blocks: plan.blocks.map((b) => (b.id === blockId ? { ...b, ...patch } : b)).sort((a, b) => a.start.localeCompare(b.start)) } } }));
}

export function removePlanBlock(blockId: string) {
  const id = state.sessionUserId;
  const plan = id ? state.plans[id] : null;
  if (!plan) return;
  setState((s) => ({ ...s, plans: { ...s.plans, [id]: { ...plan, blocks: plan.blocks.filter((b) => b.id !== blockId) } } }));
}

/** Mark a planned session done/undone and move the task's progress by that session's share. */
export function toggleBlockDone(blockId: string) {
  const id = state.sessionUserId;
  const plan = id ? state.plans[id] : null;
  const block = plan?.blocks.find((b) => b.id === blockId);
  if (!plan || !block) return;
  const task = state.tasks.find((t) => t.id === block.taskId);
  const hours = (new Date(block.end).getTime() - new Date(block.start).getTime()) / 3_600_000;
  const delta = task && task.estHours > 0 ? (hours / task.estHours) * 100 : 0;
  const done = !block.done;
  setState((s) => ({
    ...s,
    plans: { ...s.plans, [id]: { ...plan, blocks: plan.blocks.map((b) => (b.id === blockId ? { ...b, done } : b)) } },
    tasks: s.tasks.map((t) =>
      t.id === block.taskId && t.ownerId === id
        ? { ...t, progress: clampProgress(t.progress + (done ? delta : -delta)), updatedAt: new Date().toISOString() }
        : t,
    ),
  }));
}

// ---------- sections & classes ----------

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I

function newCode() {
  for (;;) {
    const code = Array.from({ length: 6 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join("");
    if (!state.sections.some((s) => s.code === code)) return code;
  }
}

/** Shareable invite link that opens the join flow for this code. */
export function inviteLink(code: string) {
  return `${window.location.origin}${window.location.pathname}#/join/${code}`;
}

/** Pull a 6-character code out of a pasted link ("…#/join/QCU3A7") or a bare code. */
export function extractCode(input: string): string | null {
  const text = input.trim();
  const fromLink = text.match(/join\/([A-Za-z0-9]{6})\b/);
  if (fromLink) return fromLink[1].toUpperCase();
  const bare = text.replace(/[\s-]/g, "");
  return /^[A-Za-z0-9]{6}$/.test(bare) ? bare.toUpperCase() : null;
}

const me = () => state.users.find((u) => u.id === state.sessionUserId) ?? null;
const ownsSection = (sectionId: string) => state.sections.some((s) => s.id === sectionId && s.ownerId === state.sessionUserId);

export function createSection(name: string, subject: string): Result & { section?: Section } {
  const user = me();
  if (user?.role !== "Professor") return { ok: false, error: "Only professors can create sections." };
  if (!name.trim()) return { ok: false, error: "Give the section a name, e.g. BSIT 3A." };
  if (!subject.trim()) return { ok: false, error: "Add the subject, e.g. Web Systems." };
  const dup = state.sections.some(
    (s) => s.ownerId === user.id && s.name.toLowerCase() === name.trim().toLowerCase() && s.subject.toLowerCase() === subject.trim().toLowerCase(),
  );
  if (dup) return { ok: false, error: "You already have this section." };
  const section: Section = { id: uid(), ownerId: user.id, name: name.trim(), subject: subject.trim(), code: newCode(), createdAt: new Date().toISOString() };
  setState((s) => ({ ...s, sections: [...s.sections, section] }));
  return { ok: true, section };
}

export function deleteSection(sectionId: string) {
  if (!ownsSection(sectionId)) return;
  setState((s) => ({
    ...s,
    sections: s.sections.filter((x) => x.id !== sectionId),
    memberships: s.memberships.filter((m) => m.sectionId !== sectionId),
    postedDeadlines: s.postedDeadlines.filter((d) => d.sectionId !== sectionId),
  }));
}

export function joinSection(input: string): Result & { section?: Section } {
  const user = me();
  if (user?.role !== "Student") return { ok: false, error: "Only students can join sections." };
  const code = extractCode(input);
  if (!code) return { ok: false, error: "That doesn't look like an invite link or 6-character code." };
  const section = state.sections.find((s) => s.code === code);
  if (!section) return { ok: false, error: `No section uses the code ${code}. Check with your professor.` };
  const existing = state.memberships.find((m) => m.sectionId === section.id && m.studentId === user.id);
  if (existing?.status === "accepted") return { ok: false, error: `You're already in ${section.name} · ${section.subject}.` };
  if (existing?.status === "pending") return { ok: false, error: `Your request to join ${section.name} is still pending.` };
  const now = new Date().toISOString();
  setState((s) => ({
    ...s,
    memberships: existing
      ? s.memberships.map((m) => (m.id === existing.id ? { ...m, status: "pending" as const, requestedAt: now, decidedAt: undefined } : m))
      : [...s.memberships, { id: uid(), sectionId: section.id, studentId: user.id, status: "pending" as const, requestedAt: now }],
  }));
  return { ok: true, section };
}

/** Student withdraws a pending request or dismisses a declined one. */
export function leaveSection(membershipId: string) {
  setState((s) => ({ ...s, memberships: s.memberships.filter((m) => !(m.id === membershipId && m.studentId === s.sessionUserId && m.status !== "accepted")) }));
}

export function decideMembership(membershipId: string, accept: boolean) {
  const m = state.memberships.find((x) => x.id === membershipId);
  if (!m || !ownsSection(m.sectionId)) return;
  setState((s) => ({
    ...s,
    memberships: s.memberships.map((x) => (x.id === membershipId ? { ...x, status: accept ? ("accepted" as const) : ("declined" as const), decidedAt: new Date().toISOString() } : x)),
  }));
}

export function removeFromSection(membershipId: string) {
  const m = state.memberships.find((x) => x.id === membershipId);
  if (!m || !ownsSection(m.sectionId)) return;
  setState((s) => ({ ...s, memberships: s.memberships.filter((x) => x.id !== membershipId) }));
}

export function postDeadline(sectionId: string, title: string, due: string, notes: string, opts: { kind?: DeadlineKind; endsAt?: string } = {}): Result {
  if (!ownsSection(sectionId)) return { ok: false, error: "Pick one of your sections." };
  if (!title.trim()) return { ok: false, error: "Give the deadline a title." };
  if (!due || Number.isNaN(new Date(due).getTime())) return { ok: false, error: "Pick a due date." };
  if (new Date(due).getTime() < Date.now()) return { ok: false, error: "The due date has already passed." };
  const d: PostedDeadline = { id: uid(), sectionId, title: title.trim(), due, endsAt: opts.endsAt, kind: opts.kind, notes: notes.trim() || undefined, createdAt: new Date().toISOString() };
  setState((s) => ({ ...s, postedDeadlines: [...s.postedDeadlines, d] }));
  return { ok: true };
}

/**
 * Remove a posted deadline. Students who already added it to their plan keep the
 * task, marked "Removed by professor" (closed, so the planner stops scheduling it).
 */
export function deletePostedDeadline(deadlineId: string) {
  const d = state.postedDeadlines.find((x) => x.id === deadlineId);
  if (!d || !ownsSection(d.sectionId)) return;
  const ext = deadlineExternalId(deadlineId);
  const stamp = new Date().toISOString();
  const note = `Removed by professor on ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}.`;
  setState((s) => ({
    ...s,
    postedDeadlines: s.postedDeadlines.filter((x) => x.id !== deadlineId),
    tasks: s.tasks.map((t) => (t.externalId === ext ? { ...t, sourceStatus: "removed" as const, notes: t.notes ? `${note}\n${t.notes}` : note, updatedAt: stamp } : t)),
  }));
}

/** Edit a posted deadline; students' linked tasks follow the new title/date/notes. */
export function updatePostedDeadline(deadlineId: string, patch: Partial<Pick<PostedDeadline, "title" | "due" | "endsAt" | "kind" | "notes">>): Result {
  const d = state.postedDeadlines.find((x) => x.id === deadlineId);
  if (!d || !ownsSection(d.sectionId)) return { ok: false, error: "That deadline isn't in one of your sections." };
  const next = { ...d, ...patch, updatedAt: new Date().toISOString() };
  if (!next.title?.trim()) return { ok: false, error: "Give the deadline a title." };
  if (Number.isNaN(new Date(next.due).getTime())) return { ok: false, error: "Pick a valid date." };
  const section = state.sections.find((x) => x.id === d.sectionId);
  const ext = deadlineExternalId(deadlineId);
  setState((s) => ({
    ...s,
    postedDeadlines: s.postedDeadlines.map((x) => (x.id === deadlineId ? next : x)),
    tasks: s.tasks.map((t) =>
      t.externalId === ext
        ? { ...t, title: `${section?.subject ?? "Class"}: ${next.title}`, deadline: next.due, notes: next.notes, updatedAt: next.updatedAt }
        : t,
    ),
  }));
  return { ok: true };
}

/** How many students can see a section's deadlines, and how many added a given one to their plan. */
export function deadlineAudience(sectionIds: string[], deadlineId?: string) {
  const students = new Set(state.memberships.filter((m) => sectionIds.includes(m.sectionId) && m.status === "accepted").map((m) => m.studentId));
  const inPlans = deadlineId ? state.tasks.filter((t) => t.externalId === deadlineExternalId(deadlineId) && t.sourceStatus !== "removed").length : 0;
  return { students: students.size, inPlans };
}

export const deadlineExternalId = (deadlineId: string) => `section-deadline-${deadlineId}`;

/** Accepted students only: the planner-ready task input for a posted deadline. */
export function deadlineTaskInput(deadlineId: string): TaskInput | null {
  const d = state.postedDeadlines.find((x) => x.id === deadlineId);
  const section = d && state.sections.find((s) => s.id === d.sectionId);
  const member = section && state.memberships.find((m) => m.sectionId === section.id && m.studentId === state.sessionUserId && m.status === "accepted");
  if (!d || !member) return null;
  return { title: `${section.subject}: ${d.title}`, type: "Class deadline", deadline: d.due, estHours: 2, priority: "Medium", progress: 0, notes: d.notes, source: "section", externalId: deadlineExternalId(d.id) };
}

export interface SectionView extends Section {
  accepted: (Membership & { student: User })[];
  pending: (Membership & { student: User })[];
  deadlines: PostedDeadline[];
}

/** Professor: own sections with roster, pending requests and posted deadlines. */
export function useMySections(): SectionView[] {
  const s = useAppState();
  return useMemo(() => {
    const users = new Map(s.users.map((u) => [u.id, u]));
    const withStudent = (m: Membership) => ({ ...m, student: users.get(m.studentId) });
    return s.sections
      .filter((x) => x.ownerId === s.sessionUserId)
      .map((x) => {
        const list = s.memberships.filter((m) => m.sectionId === x.id && users.has(m.studentId));
        return {
          ...x,
          accepted: list.filter((m) => m.status === "accepted").map(withStudent).sort((a, b) => a.student.name.localeCompare(b.student.name)),
          pending: list.filter((m) => m.status === "pending").map(withStudent).sort((a, b) => a.requestedAt.localeCompare(b.requestedAt)),
          deadlines: s.postedDeadlines.filter((d) => d.sectionId === x.id).sort((a, b) => a.due.localeCompare(b.due)),
        };
      });
  }, [s.sections, s.memberships, s.postedDeadlines, s.users, s.sessionUserId]);
}

export interface ClassView {
  membership: Membership;
  section: Section;
  professorName: string;
  deadlines: PostedDeadline[]; // only visible once accepted
}

/** Student: own join requests and accepted classes. */
export function useMyClasses(): ClassView[] {
  const s = useAppState();
  return useMemo(() => {
    const order = { accepted: 0, pending: 1, declined: 2 };
    return s.memberships
      .filter((m) => m.studentId === s.sessionUserId)
      .map((m): ClassView | null => {
        const section = s.sections.find((x) => x.id === m.sectionId);
        if (!section) return null;
        return {
          membership: m,
          section,
          professorName: s.users.find((u) => u.id === section.ownerId)?.name ?? "Professor",
          deadlines: m.status === "accepted" ? s.postedDeadlines.filter((d) => d.sectionId === section.id).sort((a, b) => a.due.localeCompare(b.due)) : [],
        };
      })
      .filter(Boolean)
      .sort((a, b) => order[a.membership.status] - order[b.membership.status] || a.section.name.localeCompare(b.section.name));
  }, [s.memberships, s.sections, s.postedDeadlines, s.users, s.sessionUserId]);
}

// ---------- wellness & guidance ----------

export interface CheckInput {
  energy: number;
  stress: number;
  sleep: number;
  workload: number;
  reflection: string;
  shared: boolean;
  followUp: boolean;
}

const clamp10 = (n: number) => Math.min(10, Math.max(1, Math.round(Number(n) || 5)));

/** Exactly what Guidance receives — the reflection text, nothing else from the check. */
export function followUpSummary(reflection: string) {
  const text = reflection.trim().replace(/\s+/g, " ").slice(0, 500);
  return text || "Requested a follow-up (no reflection written).";
}

/**
 * Save a check-in. A follow-up request is created only when the person both
 * consented to share AND asked for a follow-up.
 */
export function saveWellnessCheck(input: CheckInput): Result & { check?: WellnessCheck; request?: FollowUpRequest } {
  const user = me();
  if (!user || user.role === "Guidance") return { ok: false, error: "Wellness checks are for students and professors." };
  const shared = Boolean(input.shared);
  const followUp = shared && Boolean(input.followUp); // follow-up is impossible without consent
  const now = new Date().toISOString();
  const check: WellnessCheck = {
    id: uid(), userId: user.id, energy: clamp10(input.energy), stress: clamp10(input.stress), sleep: clamp10(input.sleep), workload: clamp10(input.workload),
    reflection: input.reflection.trim().slice(0, 500), shared, followUp, createdAt: now,
  };
  const request: FollowUpRequest | undefined = followUp
    ? {
        id: uid(), checkId: check.id, userId: user.id, name: user.name, role: user.role,
        program: user.role === "Professor" ? user.department || "Faculty" : [user.program, user.section].filter(Boolean).join(" · ") || "Student",
        summary: followUpSummary(check.reflection), createdAt: now, status: "New", updatedAt: now,
      }
    : undefined;
  setState((s) => ({ ...s, wellnessChecks: [...s.wellnessChecks, check], followUpRequests: request ? [...s.followUpRequests, request] : s.followUpRequests }));
  return { ok: true, check, request };
}

/** Own check-ins, newest first. */
export function useMyChecks(): WellnessCheck[] {
  const s = useAppState();
  return useMemo(() => s.wellnessChecks.filter((c) => c.userId === s.sessionUserId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [s.wellnessChecks, s.sessionUserId]);
}

/** Own follow-up requests (so people can see whether Guidance has reached out). */
export function useMyFollowUps(): FollowUpRequest[] {
  const s = useAppState();
  return useMemo(() => s.followUpRequests.filter((r) => r.userId === s.sessionUserId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [s.followUpRequests, s.sessionUserId]);
}

/** Guidance only: consented follow-up requests. Everyone else gets an empty list. */
export function useFollowUpQueue(): FollowUpRequest[] {
  const s = useAppState();
  return useMemo(() => {
    const viewer = s.users.find((u) => u.id === s.sessionUserId);
    if (viewer?.role !== "Guidance") return [];
    return [...s.followUpRequests].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [s.followUpRequests, s.users, s.sessionUserId]);
}

export function setFollowUpStatus(requestId: string, status: FollowUpStatus) {
  if (me()?.role !== "Guidance") return;
  if (!["New", "Contacted", "Resolved"].includes(status)) return;
  setState((s) => ({ ...s, followUpRequests: s.followUpRequests.map((r) => (r.id === requestId ? { ...r, status, updatedAt: new Date().toISOString() } : r)) }));
}

// ---------- focus timer ----------

export const DEFAULT_TIMER: FocusTimer = { mode: "focus", status: "idle", focusMin: 25, breakMin: 5, remainingMs: 25 * 60_000 };

export function getFocusTimer(): FocusTimer {
  return { ...DEFAULT_TIMER, ...(state.focusTimers[state.sessionUserId ?? ""] ?? {}) };
}

export function useFocusTimer(): FocusTimer {
  const s = useAppState();
  return useMemo(() => ({ ...DEFAULT_TIMER, ...(s.focusTimers[s.sessionUserId ?? ""] ?? {}) }), [s.focusTimers, s.sessionUserId]);
}

export function setFocusTimer(next: FocusTimer) {
  const id = state.sessionUserId;
  if (!id) return;
  setState((s) => ({ ...s, focusTimers: { ...s.focusTimers, [id]: next } }));
}

export function logFocus(entry: Omit<FocusLogEntry, "id" | "userId">) {
  const id = state.sessionUserId;
  if (!id) return;
  setState((s) => ({ ...s, focusLog: [...s.focusLog.slice(-500), { ...entry, id: uid(), userId: id }] }));
}

export function useFocusLog(): FocusLogEntry[] {
  const s = useAppState();
  return useMemo(() => s.focusLog.filter((e) => e.userId === s.sessionUserId), [s.focusLog, s.sessionUserId]);
}

// ---------- undo ----------

/**
 * Exact before/after copies of every task, posted deadline and plan a change touched.
 * Undo restores the "before" copy only where the item still equals its "after" copy,
 * so later edits (by you or another account) are never overwritten.
 */
export interface UndoRecord {
  tasks: { id: string; before: Task | null; after: Task | null }[];
  deadlines: { id: string; before: PostedDeadline | null; after: PostedDeadline | null }[];
  plans: { ownerId: string; before: Plan | null; after: Plan | null }[];
}

function diffById<T extends { id: string }>(before: T[], after: T[]) {
  const b = new Map(before.map((x) => [x.id, x]));
  const a = new Map(after.map((x) => [x.id, x]));
  const ids = new Set([...b.keys(), ...a.keys()]);
  return [...ids].filter((id) => b.get(id) !== a.get(id)).map((id) => ({ id, before: b.get(id) ?? null, after: a.get(id) ?? null }));
}

/** Run a mutation and capture what it changed. */
export function recordChange(mutate: () => void): UndoRecord {
  const before = state;
  mutate();
  const after = state;
  const owners = new Set([...Object.keys(before.plans), ...Object.keys(after.plans)]);
  return {
    tasks: diffById(before.tasks, after.tasks),
    deadlines: diffById(before.postedDeadlines, after.postedDeadlines),
    plans: [...owners].filter((o) => before.plans[o] !== after.plans[o]).map((o) => ({ ownerId: o, before: before.plans[o] ?? null, after: after.plans[o] ?? null })),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function undoChange(record: UndoRecord): { restored: number; skipped: number } {
  let restored = 0;
  let skipped = 0;
  setState((s) => {
    let tasks = s.tasks;
    for (const c of record.tasks) {
      const current = tasks.find((t) => t.id === c.id) ?? null;
      if (!same(current, c.after)) { skipped++; continue; }
      tasks = c.before ? (current ? tasks.map((t) => (t.id === c.id ? c.before : t)) : [...tasks, c.before]) : tasks.filter((t) => t.id !== c.id);
      restored++;
    }
    let deadlines = s.postedDeadlines;
    for (const c of record.deadlines) {
      const current = deadlines.find((d) => d.id === c.id) ?? null;
      if (!same(current, c.after)) { skipped++; continue; }
      deadlines = c.before ? (current ? deadlines.map((d) => (d.id === c.id ? c.before : d)) : [...deadlines, c.before]) : deadlines.filter((d) => d.id !== c.id);
      restored++;
    }
    const plans = { ...s.plans };
    for (const c of record.plans) {
      if (!same(plans[c.ownerId], c.after)) { skipped++; continue; }
      if (c.before) plans[c.ownerId] = c.before;
      else delete plans[c.ownerId];
      restored++;
    }
    return { ...s, tasks, postedDeadlines: deadlines, plans };
  });
  return { restored, skipped };
}

// ---------- roster insights (professor) ----------

export const YEAR_LEVELS = ["1st Year", "2nd Year", "3rd Year", "4th Year"] as const;
export const YEAR_NOT_SET = "Year not set";

/** Normalise free-text year levels ("3rd yr", "Third Year", "3") to the standard labels. */
export function yearBucket(yearLevel?: string): string {
  const y = (yearLevel ?? "").toLowerCase();
  if (!y.trim()) return YEAR_NOT_SET;
  if (/\b(1|1st|first)\b/.test(y)) return "1st Year";
  if (/\b(2|2nd|second)\b/.test(y)) return "2nd Year";
  if (/\b(3|3rd|third)\b/.test(y)) return "3rd Year";
  if (/\b(4|4th|fourth)\b/.test(y)) return "4th Year";
  if (/\b(5|5th|fifth)\b/.test(y)) return "5th Year";
  return YEAR_NOT_SET;
}

export interface RosterStudent {
  id: string;
  name: string;
  program?: string;
  section?: string; // from the student's own profile
  year: string; // bucketed year level
  sectionIds: string[]; // the professor's sections they're accepted in
}

export interface RosterInsights {
  total: number; // unique accepted students
  byYear: { year: string; count: number }[];
  perSection: { id: string; name: string; subject: string; accepted: number; pending: number }[];
  pending: number; // pending join requests across all sections
  students: RosterStudent[];
}

/**
 * Counts from the professor's OWN sections only, using accepted memberships and the
 * students' profile fields (name, program, section, year). Never tasks, schedules or wellness data.
 */
export function rosterInsights(s: State = state, profId = s.sessionUserId): RosterInsights {
  const own = s.sections.filter((x) => x.ownerId === profId);
  const ownIds = new Set(own.map((x) => x.id));
  const users = new Map(s.users.map((u) => [u.id, u]));
  const accepted = s.memberships.filter((m) => ownIds.has(m.sectionId) && m.status === "accepted" && users.has(m.studentId));
  const byStudent = new Map<string, RosterStudent>();
  for (const m of accepted) {
    const u = users.get(m.studentId);
    const entry = byStudent.get(u.id) ?? { id: u.id, name: u.name, program: u.program, section: u.section, year: yearBucket(u.yearLevel), sectionIds: [] };
    entry.sectionIds.push(m.sectionId);
    byStudent.set(u.id, entry);
  }
  const students = [...byStudent.values()].sort((a, b) => a.name.localeCompare(b.name));
  const years = [...YEAR_LEVELS, ...(students.some((x) => x.year === "5th Year") ? ["5th Year"] : []), YEAR_NOT_SET];
  return {
    total: students.length,
    byYear: years.map((year) => ({ year, count: students.filter((x) => x.year === year).length })),
    perSection: own.map((x) => ({
      id: x.id, name: x.name, subject: x.subject,
      accepted: accepted.filter((m) => m.sectionId === x.id).length,
      pending: s.memberships.filter((m) => m.sectionId === x.id && m.status === "pending" && users.has(m.studentId)).length,
    })),
    pending: s.memberships.filter((m) => ownIds.has(m.sectionId) && m.status === "pending" && users.has(m.studentId)).length,
    students,
  };
}

export function useRosterInsights(): RosterInsights {
  const s = useAppState();
  return useMemo(() => rosterInsights(s), [s.sections, s.memberships, s.users, s.sessionUserId]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Dashboard → My Sections roster filter hand-off (one-shot). */
export const ROSTER_FILTER_KEY = "planova.rosterFilter";

export function resetDemoData() {
  state = seed();
  persist();
  listeners.forEach((l) => l());
}

export { daysFromNow };
