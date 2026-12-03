import { useSyncExternalStore } from "react";
import type { Unsubscribe, User as FbUser } from "firebase/auth";
import type { DocumentData, Firestore, QuerySnapshot } from "firebase/firestore";
import type { FollowUpRequest, Membership, Plan, PostedDeadline, Prefs, Role, Section, Task, User, WellnessCheck } from "../types";
import { CLOUD } from "./firebaseConfig";
import { getFirebase } from "./firebase";
import {
  applyRemote, cloudSignedIn, cloudSignedOut, DEFAULT_PREFS, DEMO_PASSWORD, DEVICE_PREF_KEYS, extractCode,
  getState, normalizeEmail, setPendingGoogle, subscribeStore, updateTask, type SignupInput, type State,
} from "./store";

/**
 * Firebase Auth + Firestore sync (cloud mode only).
 *
 * Reads: role-scoped real-time listeners write into the same store the UI already uses.
 * Writes: after any local change, the docs this user may write are rebuilt from the store and
 * diffed against what Firestore last confirmed; only real differences are written. Mappings are
 * lossless both ways, so a confirmed write never echoes back as a new change.
 *
 * Layout: users/{uid} (profile + synced prefs) · users/{uid}/tasks · users/{uid}/plans/current ·
 * users/{uid}/wellness · sections/{id} · sections/{id}/members/{studentUid} · sections/{id}/deadlines ·
 * sectionCodes/{code} · followUpRequests/{id}. See firestore.rules.
 */

type Json = Record<string, unknown>;
type Result = { ok: boolean; error?: string };

// ---------- status ----------

interface CloudStatus {
  ready: boolean; // first auth state resolved
  error: string | null; // last sync/permission error (shown in the top bar)
}
let status: CloudStatus = { ready: !CLOUD, error: null };
const statusListeners = new Set<() => void>();
const setStatus = (patch: Partial<CloudStatus>) => {
  status = { ...status, ...patch };
  statusListeners.forEach((l) => l());
};
export function useCloudStatus() {
  return useSyncExternalStore(
    (l) => { statusListeners.add(l); return () => statusListeners.delete(l); },
    () => status,
    () => status,
  );
}

// ---------- helpers ----------

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as Json).sort().filter((k) => (v as Json)[k] !== undefined).map((k) => [k, sortKeys((v as Json)[k])]));
  return v;
}
const stable = (v: unknown) => JSON.stringify(sortKeys(v));
const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v)); // drops undefined

const authMessage = (e: unknown): string => {
  const code = (e as { code?: string })?.code ?? "";
  if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(code)) return "Incorrect email or password.";
  if (code.includes("email-already-in-use")) return "An account with this email already exists. Log in instead.";
  if (code.includes("weak-password")) return "Password must be at least 8 characters.";
  if (code.includes("invalid-email")) return "Enter a valid email address.";
  if (code.includes("popup-closed") || code.includes("cancelled-popup")) return "Google sign-in was closed before finishing.";
  if (code.includes("popup-blocked")) return "Your browser blocked the Google sign-in window. Allow pop-ups and try again.";
  if (code.includes("operation-not-allowed")) return "This sign-in method isn't enabled in the Firebase project.";
  if (code.includes("network-request-failed")) return "Can't reach Firebase — check your connection.";
  if (code.includes("too-many-requests")) return "Too many attempts. Wait a moment and try again.";
  if (/api-key-not-valid|invalid-api-key|configuration-not-found|unauthorized-domain/.test(code)) return "Firebase isn't configured correctly for this site (check the VITE_FIREBASE_* values and the authorized domains).";
  return "Sign-in failed. Please try again.";
};

const CLOUD_PREF_KEYS = (Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]).filter((k) => !(DEVICE_PREF_KEYS as readonly string[]).includes(k));
const cloudPrefs = (p: Partial<Prefs> = {}) => Object.fromEntries(CLOUD_PREF_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) as Partial<Prefs>;

const PROFILE_KEYS = ["name", "email", "role", "provider", "profileComplete", "program", "yearLevel", "section", "department", "handledSections", "office", "position", "createdAt"] as const;

function userDoc(u: User, prefs?: Partial<Prefs>): Json {
  const out: Json = {};
  for (const k of PROFILE_KEYS) if (u[k] !== undefined) out[k] = u[k];
  out.prefs = cloudPrefs(prefs);
  return out; // never includes passwords or device prefs (e.g. the Gemini key)
}

function userFromDoc(uid: string, d: Json): User {
  const u = { id: uid } as User;
  for (const k of PROFILE_KEYS) if (d[k] !== undefined) (u as unknown as Json)[k] = d[k];
  return u;
}

const pseudoUser = (id: string, name: string, role: Role, extra: Partial<User> = {}): User => ({ id, name, email: "", role, provider: "password", profileComplete: true, createdAt: "", ...extra });

// ---------- sync engine ----------

let db: Firestore | null = null;
let fs: typeof import("firebase/firestore") | null = null;
let me: { uid: string; role: Role } | null = null;
const synced = new Map<string, string>(); // path → stable JSON last confirmed by / sent to Firestore
const remote = new Map<string, Json>(); // path → raw data (keeps fields we don't model, e.g. member profile)
const listenerPaths = new Map<string, Set<string>>(); // listener key → doc paths it owns
const unsubs = new Map<string, () => void>();
const seenDeadlines = new Map<string, Set<string>>(); // sectionId → deadline ids seen (student reconciliation)
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let stopStore: (() => void) | null = null;

function listen(key: string, start: () => () => void) {
  if (!unsubs.has(key)) unsubs.set(key, start());
}
function unlisten(key: string) {
  unsubs.get(key)?.();
  unsubs.delete(key);
  for (const p of listenerPaths.get(key) ?? []) { synced.delete(p); remote.delete(p); }
  listenerPaths.delete(key);
}

/** Record a snapshot's docs as confirmed (so they aren't pushed back), returning [id, data] pairs. */
function absorb(key: string, collectionPath: string, snap: QuerySnapshot<DocumentData>, pathOf?: (id: string, data: Json) => string) {
  const paths = new Set<string>();
  const docs: [string, Json][] = [];
  snap.forEach((d) => {
    const data = d.data() as Json;
    const path = pathOf ? pathOf(d.id, data) : `${collectionPath}/${d.id}`;
    paths.add(path);
    synced.set(path, stable(data));
    remote.set(path, data);
    docs.push([d.id, data]);
  });
  for (const p of listenerPaths.get(key) ?? []) if (!paths.has(p)) { synced.delete(p); remote.delete(p); }
  listenerPaths.set(key, paths);
  return docs;
}

const onError = (where: string) => (e: unknown) => setStatus({ error: `Sync paused (${where}): ${(e as Error).message ?? e}` });

function startSync(uid: string, role: Role) {
  if (!db || !fs) return;
  const { collection, collectionGroup, doc, onSnapshot, query, where } = fs;
  const D = db;
  me = { uid, role };

  // users/{uid}: profile + synced prefs
  listen("me", () => onSnapshot(doc(D, "users", uid), (snap) => {
    if (!snap.exists()) return;
    const data = snap.data() as Json;
    synced.set(`users/${uid}`, stable(data));
    remote.set(`users/${uid}`, data);
    const u = userFromDoc(uid, data);
    applyRemote((s) => ({
      ...s,
      users: [...s.users.filter((x) => x.id !== uid), u],
      prefs: { ...s.prefs, [uid]: { ...DEFAULT_PREFS, ...(s.prefs[uid] ?? {}), ...((data.prefs as Partial<Prefs>) ?? {}) } },
    }));
  }, onError("profile")));

  const own = (sub: string, apply: (docs: [string, Json][], s: State) => State) =>
    listen(sub, () => onSnapshot(collection(D, "users", uid, sub), (snap) => {
      const docs = absorb(sub, `users/${uid}/${sub}`, snap);
      applyRemote((s) => apply(docs, s));
    }, onError(sub)));

  if (role !== "Guidance") {
    own("tasks", (docs, s) => ({ ...s, tasks: [...s.tasks.filter((t) => t.ownerId !== uid), ...docs.map(([id, d]) => ({ ...(d as unknown as Task), id, ownerId: uid }))] }));
    own("plans", (docs, s) => {
      const plans = { ...s.plans };
      const cur = docs.find(([id]) => id === "current");
      if (cur) plans[uid] = { ...(cur[1] as unknown as Plan), ownerId: uid };
      else delete plans[uid];
      return { ...s, plans };
    });
    own("wellness", (docs, s) => ({ ...s, wellnessChecks: [...s.wellnessChecks.filter((c) => c.userId !== uid), ...docs.map(([id, d]) => ({ ...(d as unknown as WellnessCheck), id, userId: uid }))] }));
  }

  // follow-up requests: Guidance sees the queue; others see their own (for status)
  const fq = role === "Guidance" ? collection(D, "followUpRequests") : query(collection(D, "followUpRequests"), where("userId", "==", uid));
  listen("followUps", () => onSnapshot(fq, (snap) => {
    const docs = absorb("followUps", "followUpRequests", snap);
    applyRemote((s) => ({ ...s, followUpRequests: docs.map(([id, d]) => ({ ...(d as unknown as FollowUpRequest), id })) }));
  }, onError("follow-ups")));

  if (role === "Professor") {
    listen("ownCodes", () => onSnapshot(query(collection(D, "sectionCodes"), where("ownerId", "==", uid)), (snap) => { absorb("ownCodes", "sectionCodes", snap); }, onError("codes")));
    listen("ownSections", () => onSnapshot(query(collection(D, "sections"), where("ownerId", "==", uid)), (snap) => {
      const docs = absorb("ownSections", "sections", snap);
      const ids = new Set(docs.map(([id]) => id));
      for (const key of [...unsubs.keys()]) {
        const m = key.match(/^(members|deadlines):(.+)$/);
        if (m && !ids.has(m[2])) unlisten(key);
      }
      docs.forEach(([sid]) => { watchMembers(sid); watchDeadlines(sid, false); });
      applyRemote((s) => ({
        ...s,
        sections: [...s.sections.filter((x) => x.ownerId !== uid), ...docs.map(([id, d]) => sectionFromDoc(id, d))],
        memberships: s.memberships.filter((m) => !s.sections.some((x) => x.id === m.sectionId && x.ownerId === uid) || ids.has(m.sectionId)),
        postedDeadlines: s.postedDeadlines.filter((x) => !s.sections.some((y) => y.id === x.sectionId && y.ownerId === uid) || ids.has(x.sectionId)),
      }));
    }, onError("sections")));
  }

  if (role === "Student") {
    // my join requests / memberships across all sections
    listen("myMemberships", () => onSnapshot(query(collectionGroup(D, "members"), where("uid", "==", uid)), (snap) => {
      const docs = absorb("myMemberships", "", snap, (id) => `sections/${sidOf(snap, id)}/members/${uid}`);
      const mine = docs.map(([id, d]) => membershipFromDoc(sidOf(snap, id), uid, d));
      const sids = new Set(mine.map((m) => m.sectionId));
      for (const key of [...unsubs.keys()]) {
        const m = key.match(/^(section|deadlines):(.+)$/);
        if (m && !sids.has(m[2])) unlisten(key);
      }
      for (const m of mine) {
        watchSection(m.sectionId);
        if (m.status === "accepted") watchDeadlines(m.sectionId, true);
        else unlisten(`deadlines:${m.sectionId}`);
      }
      applyRemote((s) => ({
        ...s,
        memberships: [...s.memberships.filter((m) => m.studentId !== uid), ...mine],
        postedDeadlines: s.postedDeadlines.filter((d) => mine.some((m) => m.sectionId === d.sectionId && m.status === "accepted")),
        sections: s.sections.filter((x) => sids.has(x.id)),
      }));
    }, onError("classes")));
  }

  // push local changes (debounced)
  stopStore = subscribeStore(() => {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(push, 250);
  });
}

function sidOf(snap: QuerySnapshot<DocumentData>, id: string) {
  let sid = "";
  snap.forEach((d) => { if (d.id === id) sid = d.ref.parent.parent?.id ?? ""; });
  return sid;
}

const sectionFromDoc = (id: string, d: Json): Section => ({ id, ownerId: String(d.ownerId), name: String(d.name), subject: String(d.subject), code: String(d.code), createdAt: String(d.createdAt ?? "") });
const membershipFromDoc = (sid: string, studentId: string, d: Json): Membership => clean({ id: `${sid}_${studentId}`, sectionId: sid, studentId, status: d.status as Membership["status"], requestedAt: String(d.requestedAt ?? ""), decidedAt: d.decidedAt as string | undefined });

function watchSection(sid: string) {
  const { doc, onSnapshot } = fs;
  listen(`section:${sid}`, () => onSnapshot(doc(db, "sections", sid), (snap) => {
    if (!snap.exists()) return;
    const d = snap.data() as Json;
    const owner = pseudoUser(String(d.ownerId), String(d.ownerName ?? "Professor"), "Professor");
    applyRemote((s) => ({
      ...s,
      sections: [...s.sections.filter((x) => x.id !== sid), sectionFromDoc(sid, d)],
      users: s.users.some((u) => u.id === owner.id) ? s.users : [...s.users, owner],
    }));
  }, onError("class")));
}

function watchMembers(sid: string) {
  const { collection, onSnapshot } = fs;
  listen(`members:${sid}`, () => onSnapshot(collection(db, "sections", sid, "members"), (snap) => {
    const docs = absorb(`members:${sid}`, `sections/${sid}/members`, snap);
    applyRemote((s) => {
      const students = docs.map(([id, d]) => pseudoUser(id, String(d.name ?? "Student"), "Student", { program: d.program as string, section: d.section as string, yearLevel: d.yearLevel as string }));
      const ids = new Set(students.map((u) => u.id));
      return {
        ...s,
        memberships: [...s.memberships.filter((m) => m.sectionId !== sid), ...docs.map(([id, d]) => membershipFromDoc(sid, id, d))],
        users: [...s.users.filter((u) => !ids.has(u.id) || u.id === s.sessionUserId), ...students.filter((u) => u.id !== s.sessionUserId)],
      };
    });
  }, onError("roster")));
}

function watchDeadlines(sid: string, student: boolean) {
  const { collection, onSnapshot } = fs;
  listen(`deadlines:${sid}`, () => onSnapshot(collection(db, "sections", sid, "deadlines"), (snap) => {
    const docs = absorb(`deadlines:${sid}`, `sections/${sid}/deadlines`, snap);
    const list = docs.map(([id, d]) => ({ ...(d as unknown as PostedDeadline), id, sectionId: sid }));
    applyRemote((s) => ({ ...s, postedDeadlines: [...s.postedDeadlines.filter((x) => x.sectionId !== sid), ...list] }));
    if (student) reconcileLinkedTasks(sid, list, snap);
  }, onError("deadlines")));
}

/**
 * Professors can't write students' tasks, so each student's device keeps its linked tasks in step:
 * edited deadline → task updated; deleted deadline → task kept but marked "Removed by professor".
 */
function reconcileLinkedTasks(sid: string, list: PostedDeadline[], snap: QuerySnapshot<DocumentData>) {
  const s = getState();
  const uid = s.sessionUserId;
  const subject = s.sections.find((x) => x.id === sid)?.subject ?? "Class";
  const seen = seenDeadlines.get(sid) ?? new Set<string>();
  const removed = snap.docChanges().filter((c) => c.type === "removed").map((c) => c.doc.id);
  for (const t of s.tasks.filter((x) => x.ownerId === uid && x.externalId?.startsWith("section-deadline-"))) {
    const did = t.externalId.slice("section-deadline-".length);
    const d = list.find((x) => x.id === did);
    if (d) {
      const title = `${subject}: ${d.title}`;
      if (t.title !== title || t.deadline !== d.due || (t.notes ?? "") !== (d.notes ?? "")) updateTask(t.id, { title, deadline: d.due, notes: d.notes });
    } else if ((removed.includes(did) || seen.has(did)) && t.sourceStatus !== "removed") {
      const note = `Removed by professor on ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}.`;
      applyRemote((st) => ({ ...st, tasks: st.tasks.map((x) => (x.id === t.id ? { ...x, sourceStatus: "removed", notes: x.notes ? `${note}\n${x.notes}` : note, updatedAt: new Date().toISOString() } : x)) }));
    }
  }
  list.forEach((d) => seen.add(d.id));
  seenDeadlines.set(sid, seen);
}

/** Every doc this user may write, rebuilt from the store. */
function localDocs(s: State): Map<string, Json> {
  const out = new Map<string, Json>();
  if (!me) return out;
  const { uid, role } = me;
  const self = s.users.find((u) => u.id === uid);
  if (self) out.set(`users/${uid}`, { ...(remote.get(`users/${uid}`) ?? {}), ...userDoc(self, s.prefs[uid]) });
  if (role !== "Guidance") {
    s.tasks.filter((t) => t.ownerId === uid).forEach((t) => out.set(`users/${uid}/tasks/${t.id}`, clean(t) as unknown as Json));
    if (s.plans[uid]) out.set(`users/${uid}/plans/current`, clean(s.plans[uid]) as unknown as Json);
    s.wellnessChecks.filter((c) => c.userId === uid).forEach((c) => out.set(`users/${uid}/wellness/${c.id}`, clean(c) as unknown as Json));
  }
  if (role === "Professor") {
    const mine = s.sections.filter((x) => x.ownerId === uid);
    for (const x of mine) {
      out.set(`sections/${x.id}`, clean({ ownerId: uid, ownerName: self?.name, name: x.name, subject: x.subject, code: x.code, createdAt: x.createdAt }));
      out.set(`sectionCodes/${x.code}`, clean({ sectionId: x.id, ownerId: uid, ownerName: self?.name, name: x.name, subject: x.subject }));
    }
    const ids = new Set(mine.map((x) => x.id));
    s.memberships.filter((m) => ids.has(m.sectionId)).forEach((m) => {
      const path = `sections/${m.sectionId}/members/${m.studentId}`;
      if (remote.has(path)) out.set(path, clean({ ...remote.get(path), status: m.status, decidedAt: m.decidedAt }));
    });
    s.postedDeadlines.filter((d) => ids.has(d.sectionId)).forEach((d) => out.set(`sections/${d.sectionId}/deadlines/${d.id}`, clean(d) as unknown as Json));
  }
  if (role === "Student") {
    s.memberships.filter((m) => m.studentId === uid).forEach((m) => {
      const path = `sections/${m.sectionId}/members/${uid}`;
      if (remote.has(path)) out.set(path, clean({ ...remote.get(path), status: m.status, requestedAt: m.requestedAt, decidedAt: m.decidedAt }));
    });
  }
  const requests = role === "Guidance" ? s.followUpRequests : s.followUpRequests.filter((r) => r.userId === uid);
  requests.forEach((r) => out.set(`followUpRequests/${r.id}`, clean(r) as unknown as Json));
  return out;
}

/** Paths this user is allowed (and expected) to delete when they disappear locally. */
function deletable(path: string): boolean {
  if (!me) return false;
  const { uid, role } = me;
  if (new RegExp(`^users/${uid}/(tasks|plans|wellness)/`).test(path)) return true;
  if (role === "Professor") {
    const sec = path.match(/^sections\/([^/]+)/)?.[1];
    if (sec && remote.get(`sections/${sec}`)?.ownerId === uid) return true;
    if (path.startsWith("sectionCodes/") && remote.get(path)?.ownerId === uid) return true;
  }
  if (role === "Student") {
    const m = path.match(/^sections\/[^/]+\/members\/([^/]+)$/);
    if (m && m[1] === uid && remote.get(path)?.status !== "accepted") return true;
  }
  return false;
}

async function push() {
  pushTimer = null;
  if (!db || !fs || !me) return;
  const { doc, setDoc, deleteDoc } = fs;
  const docs = localDocs(getState());
  const writes: Promise<unknown>[] = [];
  for (const [path, data] of docs) {
    const json = stable(data);
    if (synced.get(path) === json) continue;
    synced.set(path, json);
    remote.set(path, data);
    writes.push(setDoc(doc(db, path), data));
  }
  for (const path of [...synced.keys()]) {
    if (docs.has(path) || !deletable(path)) continue;
    synced.delete(path);
    remote.delete(path);
    writes.push(deleteDoc(doc(db, path)));
  }
  if (!writes.length) return;
  try {
    await Promise.all(writes);
    if (status.error) setStatus({ error: null });
  } catch (e) {
    // Rejected writes are rolled back by Firestore; listeners then restore the server's version.
    setStatus({ error: `A change couldn't be saved: ${(e as Error).message ?? e}` });
  }
}

function stopSync() {
  stopStore?.();
  stopStore = null;
  if (pushTimer) clearTimeout(pushTimer);
  for (const key of [...unsubs.keys()]) unlisten(key);
  synced.clear();
  remote.clear();
  seenDeadlines.clear();
  me = null;
}

// ---------- auth ----------

let creatingProfile = false;
let authUnsub: Unsubscribe | null = null;

async function loadProfile(fbUser: FbUser) {
  const { doc, getDoc } = fs;
  const snap = await getDoc(doc(db, "users", fbUser.uid));
  if (!snap.exists()) {
    // Signed in (e.g. Google) but no Planova profile yet → "Complete your profile".
    setPendingGoogle({ email: fbUser.email ?? "", name: fbUser.displayName ?? "" });
    setStatus({ ready: true });
    return;
  }
  const data = snap.data() as Json;
  const user = userFromDoc(fbUser.uid, data);
  stopSync();
  cloudSignedIn(user, (data.prefs as Partial<Prefs>) ?? {});
  remote.set(`users/${fbUser.uid}`, data);
  synced.set(`users/${fbUser.uid}`, stable(data));
  startSync(fbUser.uid, user.role);
  setStatus({ ready: true, error: null });
}

/** Start listening to Firebase Auth (call once at app start in cloud mode). */
export function startCloud() {
  if (!CLOUD || authUnsub) return;
  getFirebase()
    .then(async (h) => {
      db = h.db;
      fs = await import("firebase/firestore");
      const { onAuthStateChanged } = await import("firebase/auth");
      authUnsub = onAuthStateChanged(h.auth, (u) => {
        if (creatingProfile) return;
        if (!u) {
          stopSync();
          cloudSignedOut();
          setStatus({ ready: true });
          return;
        }
        loadProfile(u).catch((e) => setStatus({ ready: true, error: `Couldn't load your profile: ${(e as Error).message}` }));
      });
    })
    .catch((e) => setStatus({ ready: true, error: `Firebase failed to start: ${(e as Error).message}` }));
}

async function signIn(email: string, password: string): Promise<Result & { code?: string }> {
  try {
    const { auth } = await getFirebase();
    const { signInWithEmailAndPassword } = await import("firebase/auth");
    await signInWithEmailAndPassword(auth, normalizeEmail(email), password);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: authMessage(e), code: (e as { code?: string })?.code ?? "" };
  }
}

export async function cloudLogin(email: string, password: string): Promise<Result> {
  const { ok, error } = await signIn(email, password);
  return { ok, error };
}

export async function cloudDemo(role: Role): Promise<Result> {
  const email = role === "Student" ? "mika.reyes@qcu.edu.ph" : role === "Professor" ? "carlo.santos@qcu.edu.ph" : "ana.villanueva@qcu.edu.ph";
  const r = await signIn(email, DEMO_PASSWORD);
  if (r.ok) return { ok: true };
  // Only "account doesn't exist / wrong password" means the demo wasn't seeded; show other errors as they are.
  return { ok: false, error: /invalid-credential|user-not-found|wrong-password|invalid-login/.test(r.code ?? "") ? "Demo accounts aren't set up in this Firebase project yet — run `pnpm seed` (see README)." : r.error };
}

const profileFields = (role: Role, program: string, section: string): Partial<User> =>
  role === "Professor" ? { department: program.trim() || undefined, handledSections: section.trim() || undefined } : { program: program.trim() || undefined, section: section.trim() || undefined };

async function createProfile(fbUser: FbUser, user: User) {
  const { doc, setDoc } = fs ?? (await import("firebase/firestore"));
  const { db: D } = await getFirebase();
  await setDoc(doc(D, "users", fbUser.uid), clean(userDoc(user, DEFAULT_PREFS)));
}

export async function cloudSignup(input: SignupInput): Promise<Result> {
  if (input.role === "Guidance") return { ok: false, error: "Guidance accounts are provided by the university." };
  if (!input.name.trim()) return { ok: false, error: "Enter your full name." };
  if (input.password.length < 8) return { ok: false, error: "Password must be at least 8 characters." };
  creatingProfile = true;
  try {
    const { auth } = await getFirebase();
    const { createUserWithEmailAndPassword, updateProfile } = await import("firebase/auth");
    const cred = await createUserWithEmailAndPassword(auth, normalizeEmail(input.email), input.password);
    await updateProfile(cred.user, { displayName: input.name.trim() });
    const user: User = { id: cred.user.uid, name: input.name.trim(), email: normalizeEmail(input.email), role: input.role, provider: "password", profileComplete: true, createdAt: new Date().toISOString(), ...profileFields(input.role, input.program, input.section) };
    await createProfile(cred.user, user);
    creatingProfile = false;
    await loadProfile(cred.user);
    return { ok: true };
  } catch (e) {
    creatingProfile = false;
    return { ok: false, error: authMessage(e) };
  }
}

/** Real Google sign-in. Existing profile → its dashboard; new → "Complete your profile". */
export async function cloudGoogle(): Promise<{ status: "signed-in" | "needs-profile" | "error"; error?: string }> {
  try {
    const { auth } = await getFirebase();
    const { GoogleAuthProvider, signInWithPopup } = await import("firebase/auth");
    creatingProfile = true;
    const cred = await signInWithPopup(auth, new GoogleAuthProvider());
    creatingProfile = false;
    await loadProfile(cred.user);
    return { status: getState().pendingGoogle ? "needs-profile" : "signed-in" };
  } catch (e) {
    creatingProfile = false;
    return { status: "error", error: authMessage(e) };
  }
}

export async function cloudCompleteProfile(input: { name: string; role: Role; program: string; section: string }): Promise<Result> {
  if (input.role === "Guidance") return { ok: false, error: "Guidance accounts are provided by the university." };
  if (!input.name.trim()) return { ok: false, error: "Enter your full name." };
  try {
    const { auth } = await getFirebase();
    const fbUser = auth.currentUser;
    if (!fbUser) return { ok: false, error: "Your sign-in expired. Please try again." };
    const user: User = { id: fbUser.uid, name: input.name.trim(), email: fbUser.email ?? "", role: input.role, provider: fbUser.providerData.some((p) => p.providerId === "google.com") ? "google" : "password", profileComplete: true, createdAt: new Date().toISOString(), ...profileFields(input.role, input.program, input.section) };
    await createProfile(fbUser, user);
    await loadProfile(fbUser);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Couldn't save your profile: ${(e as Error).message}` };
  }
}

export async function cloudLogout() {
  const { auth } = await getFirebase();
  const { signOut } = await import("firebase/auth");
  stopSync();
  setPendingGoogle(null);
  await signOut(auth);
}

/** Student: look up an invite code and send a join request (pending until the professor accepts). */
export async function cloudJoin(input: string): Promise<Result & { section?: { name: string; subject: string } }> {
  const s = getState();
  const self = s.users.find((u) => u.id === s.sessionUserId);
  if (self?.role !== "Student") return { ok: false, error: "Only students can join sections." };
  const code = extractCode(input);
  if (!code) return { ok: false, error: "That doesn't look like an invite link or 6-character code." };
  try {
    const { db: D } = await getFirebase();
    const { doc, getDoc, setDoc, updateDoc, deleteField } = await import("firebase/firestore");
    const codeSnap = await getDoc(doc(D, "sectionCodes", code));
    if (!codeSnap.exists()) return { ok: false, error: `No section uses the code ${code}. Check with your professor.` };
    const c = codeSnap.data() as Json;
    const section = { name: String(c.name), subject: String(c.subject) };
    const existing = s.memberships.find((m) => m.sectionId === c.sectionId && m.studentId === self.id);
    if (existing?.status === "accepted") return { ok: false, error: `You're already in ${section.name} · ${section.subject}.` };
    if (existing?.status === "pending") return { ok: false, error: `Your request to join ${section.name} is still pending.` };
    const ref = doc(D, "sections", String(c.sectionId), "members", self.id);
    const now = new Date().toISOString();
    if (existing?.status === "declined") await updateDoc(ref, { status: "pending", requestedAt: now, decidedAt: deleteField() });
    else await setDoc(ref, clean({ uid: self.id, status: "pending", requestedAt: now, name: self.name, program: self.program, section: self.section, yearLevel: self.yearLevel }));
    return { ok: true, section };
  } catch (e) {
    return { ok: false, error: `Couldn't send the request: ${(e as Error).message}` };
  }
}
