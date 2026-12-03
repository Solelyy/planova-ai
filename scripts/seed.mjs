#!/usr/bin/env node
/**
 * Seed the Planova demo into Firebase (Auth + Firestore). Safe to re-run (overwrites demo docs only).
 *
 *   Real project:  GOOGLE_APPLICATION_CREDENTIALS=./service-account.json pnpm seed
 *   Emulators:     FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 pnpm seed
 *
 * The project id comes from FIREBASE_PROJECT_ID or VITE_FIREBASE_PROJECT_ID (.env.local is read automatically).
 * Uses the Admin SDK, which is also how the Guidance role is assigned — clients can never set it.
 */
import { existsSync, readFileSync } from "node:fs";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

for (const file of [".env.local", ".env"]) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
if (!projectId) {
  console.error("Set FIREBASE_PROJECT_ID (or VITE_FIREBASE_PROJECT_ID in .env.local).");
  process.exit(1);
}
const emulated = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
initializeApp(emulated ? { projectId } : { projectId, credential: applicationDefault() });
const auth = getAuth();
const db = getFirestore();

const PASSWORD = "demo1234";
const now = new Date().toISOString();
const pad = (n) => String(n).padStart(2, "0");
/** Local "YYYY-MM-DDTHH:mm", `days` from today at hh:mm (same format the app stores). */
const at = (days, hh, mm = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hh, mm, 0, 0);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const prefs = (extra = {}) => ({ notifications: true, workingDays: [1, 2, 3, 4, 5, 6], workStart: "08:00", workEnd: "19:00", breakMinutes: 30, classroomStatus: "disconnected", ...extra });

const BSIT = "BS Information Technology";
const BSCS = "BS Computer Science";
const people = [
  { uid: "demo-student", name: "Mika Reyes", email: "mika.reyes@qcu.edu.ph", role: "Student", program: BSIT, section: "BSIT 3A", yearLevel: "3rd Year" },
  { uid: "demo-professor", name: "Prof. Carlo Santos", email: "carlo.santos@qcu.edu.ph", role: "Professor", department: "College of Computer Studies", handledSections: "BSIT 3A, BSCS 2B", prefs: prefs({ workingDays: [1, 2, 3, 4, 5], workEnd: "18:00" }) },
  { uid: "demo-guidance", name: "Ana Villanueva", email: "ana.villanueva@qcu.edu.ph", role: "Guidance", office: "QCU Guidance Office", position: "Guidance Counselor", prefs: prefs({ workingDays: [1, 2, 3, 4, 5], workEnd: "17:00" }) },
  { uid: "demo-juan", name: "Juan Luna", email: "juan.luna@qcu.edu.ph", role: "Student", program: BSIT, section: "BSIT 3A", yearLevel: "3rd Year" },
  { uid: "demo-janelle", name: "Janelle Cruz", email: "janelle.cruz@qcu.edu.ph", role: "Student", program: BSIT, section: "BSIT 3A", yearLevel: "3rd Year" },
  { uid: "demo-paolo", name: "Paolo Garcia", email: "paolo.garcia@qcu.edu.ph", role: "Student", program: BSCS, section: "BSCS 2B", yearLevel: "2nd Year" },
  { uid: "demo-kyle", name: "Kyle Mendoza", email: "kyle.mendoza@qcu.edu.ph", role: "Student", program: BSIT, section: "BSIT 3A", yearLevel: "3rd Year" },
  { uid: "demo-rica", name: "Rica Dizon", email: "rica.dizon@qcu.edu.ph", role: "Student", program: BSIT, section: "BSIT 4A", yearLevel: "4th Year" },
  { uid: "demo-sam", name: "Sam Cruz", email: "sam.cruz@qcu.edu.ph", role: "Student", program: BSIT, section: "BSIT 3A" },
  { uid: "demo-nina", name: "Nina Ramos", email: "nina.ramos@qcu.edu.ph", role: "Student", program: BSCS, section: "BSCS 2B", yearLevel: "2nd Year" },
  { uid: "demo-bea", name: "Bea Santos", email: "bea.santos@qcu.edu.ph", role: "Student", program: BSCS, section: "BSCS 2B", yearLevel: "2nd Year" },
  { uid: "demo-miguel", name: "Miguel Tan", email: "miguel.tan@qcu.edu.ph", role: "Student", program: BSCS, section: "BSCS 1A", yearLevel: "1st Year" },
  { uid: "demo-lara", name: "Lara Gomez", email: "lara.gomez@qcu.edu.ph", role: "Student", program: BSCS, section: "BSCS 2B", yearLevel: "2nd Year" },
];
const byUid = Object.fromEntries(people.map((p) => [p.uid, p]));

async function upsertAuthUser(p) {
  try {
    await auth.updateUser(p.uid, { email: p.email, password: PASSWORD, displayName: p.name, emailVerified: true });
  } catch (e) {
    if (e.code !== "auth/user-not-found") throw e;
    await auth.createUser({ uid: p.uid, email: p.email, password: PASSWORD, displayName: p.name, emailVerified: true });
  }
}

const task = (id, t) => ({ id, ownerId: t.ownerId, source: "manual", createdAt: now, updatedAt: now, ...t });

async function main() {
  console.log(`Seeding project "${projectId}"${emulated ? " (emulators)" : ""}…`);
  const batch = db.batch();

  for (const p of people) {
    await upsertAuthUser(p);
    const { uid, prefs: customPrefs, ...profile } = p;
    batch.set(db.doc(`users/${uid}`), { ...profile, provider: "password", profileComplete: true, createdAt: now, prefs: customPrefs ?? prefs() });
  }

  const tasks = {
    "demo-student": [
      task("seed-t1", { ownerId: "demo-student", title: "Capstone Chapter 3", type: "Project", deadline: at(0, 23, 59), estHours: 6, priority: "High", progress: 75 }),
      task("seed-t2", { ownerId: "demo-student", title: "Data Structures exam", type: "Exam", deadline: at(2, 9), estHours: 5, priority: "High", progress: 40 }),
      task("seed-t3", { ownerId: "demo-student", title: "UI prototype revisions", type: "Assignment", deadline: at(4, 17), estHours: 4, priority: "Medium", progress: 20 }),
      task("seed-t4", { ownerId: "demo-student", title: "Part-time shift", type: "Work", deadline: at(5, 14), estHours: 6, priority: "Medium", progress: 0 }),
    ],
    "demo-professor": [
      task("seed-p1", { ownerId: "demo-professor", title: "Grade Web Systems projects", type: "Grading", deadline: at(0, 23, 59), estHours: 5, priority: "High", progress: 75 }),
      task("seed-p2", { ownerId: "demo-professor", title: "Prepare Database lecture", type: "Class prep", deadline: at(2, 8), estHours: 3, priority: "Medium", progress: 40 }),
      task("seed-p3", { ownerId: "demo-professor", title: "Post midterm rubric", type: "Class prep", deadline: at(4, 17), estHours: 2, priority: "Low", progress: 10 }),
      task("seed-p4", { ownerId: "demo-professor", title: "BSIT 3A · IT Capstone class", type: "Class session", deadline: at(1, 10), estHours: 3, priority: "High", progress: 0 }),
    ],
  };
  for (const [uid, list] of Object.entries(tasks)) for (const t of list) batch.set(db.doc(`users/${uid}/tasks/${t.id}`), t);

  const sections = [
    { id: "demo-section-3a", name: "BSIT 3A", subject: "IT Capstone", code: "QCU3A7" },
    { id: "demo-section-2b", name: "BSCS 2B", subject: "Database Systems", code: "DBS2B9" },
  ];
  for (const s of sections) {
    batch.set(db.doc(`sections/${s.id}`), { ownerId: "demo-professor", ownerName: "Prof. Carlo Santos", name: s.name, subject: s.subject, code: s.code, createdAt: now });
    batch.set(db.doc(`sectionCodes/${s.code}`), { sectionId: s.id, ownerId: "demo-professor", ownerName: "Prof. Carlo Santos", name: s.name, subject: s.subject });
  }

  const members = [
    ["demo-section-3a", "demo-janelle", "accepted"], ["demo-section-3a", "demo-juan", "pending"], ["demo-section-3a", "demo-kyle", "accepted"],
    ["demo-section-3a", "demo-rica", "accepted"], ["demo-section-3a", "demo-sam", "accepted"], ["demo-section-3a", "demo-nina", "accepted"],
    ["demo-section-2b", "demo-paolo", "accepted"], ["demo-section-2b", "demo-nina", "accepted"], ["demo-section-2b", "demo-bea", "accepted"],
    ["demo-section-2b", "demo-miguel", "accepted"], ["demo-section-2b", "demo-lara", "pending"],
  ];
  for (const [sid, uid, status] of members) {
    const p = byUid[uid];
    const doc = { uid, status, requestedAt: now, name: p.name, program: p.program, section: p.section, ...(p.yearLevel ? { yearLevel: p.yearLevel } : {}) };
    if (status !== "pending") doc.decidedAt = now;
    batch.set(db.doc(`sections/${sid}/members/${uid}`), doc);
  }

  batch.set(db.doc("sections/demo-section-3a/deadlines/demo-d1"), { id: "demo-d1", sectionId: "demo-section-3a", title: "Capstone Chapter 4 draft", due: at(6, 23, 59), notes: "Upload the PDF to the class drive. Include the updated ERD.", createdAt: now });
  batch.set(db.doc("sections/demo-section-2b/deadlines/demo-d2"), { id: "demo-d2", sectionId: "demo-section-2b", title: "ERD activity", due: at(3, 17), createdAt: now });

  const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
  batch.set(db.doc("followUpRequests/demo-f1"), { id: "demo-f1", checkId: "demo-c1", userId: "demo-janelle", name: "Janelle Cruz", role: "Student", program: `${BSIT} · BSIT 3A`, summary: "Feeling stretched between capstone work and family responsibilities.", createdAt: daysAgo(0), status: "New", updatedAt: daysAgo(0) });
  batch.set(db.doc("followUpRequests/demo-f2"), { id: "demo-f2", checkId: "demo-c2", userId: "demo-paolo", name: "Paolo Garcia", role: "Student", program: `${BSCS} · BSCS 2B`, summary: "Sleep has been limited during midterm week.", createdAt: daysAgo(2), status: "Contacted", updatedAt: daysAgo(1) });

  await batch.commit();
  console.log(`Done: ${people.length} accounts (password "${PASSWORD}"), 2 sections (QCU3A7, DBS2B9), ${members.length} memberships, 2 deadlines, 2 follow-ups.`);
}

main().catch((e) => {
  console.error("Seeding failed:", e.message ?? e);
  process.exit(1);
});
