// Firestore security-rules tests. Run with the emulator (needs Java 11+):
//   pnpm test:rules
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc, collection, collectionGroup, query, where } from "firebase/firestore";

let env;
const as = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080").split(":");
  env = await initializeTestEnvironment({ projectId: "demo-planova-rules", firestore: { rules: readFileSync("firestore.rules", "utf8"), host, port: Number(port) } });
});
after(async () => env?.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const user = (uid, role, name) => setDoc(doc(db, "users", uid), { name, role, email: `${uid}@qcu.edu.ph` });
    await user("stu", "Student", "Mika");
    await user("stu2", "Student", "Juan");
    await user("prof", "Professor", "Carlo");
    await user("prof2", "Professor", "Lea");
    await user("guide", "Guidance", "Ana");
    await setDoc(doc(db, "users/stu/tasks/t1"), { title: "Capstone", ownerId: "stu" });
    await setDoc(doc(db, "users/stu/wellness/w1"), { stress: 9, reflection: "private" });
    await setDoc(doc(db, "sections/s1"), { ownerId: "prof", name: "BSIT 3A", subject: "IT Capstone", code: "QCU3A7" });
    await setDoc(doc(db, "sectionCodes/QCU3A7"), { sectionId: "s1", ownerId: "prof", name: "BSIT 3A", subject: "IT Capstone" });
    await setDoc(doc(db, "sections/s1/deadlines/d1"), { title: "Chapter 4", sectionId: "s1" });
    await setDoc(doc(db, "followUpRequests/f1"), { id: "f1", userId: "stu2", name: "Juan", role: "Student", program: "BSIT", summary: "Tired", status: "New", createdAt: "x", updatedAt: "x", checkId: "c" });
  });
});

describe("users: private data is owner-only", () => {
  test("owner reads own profile, tasks and wellness", async () => {
    await assertSucceeds(getDoc(doc(as("stu"), "users/stu")));
    await assertSucceeds(getDoc(doc(as("stu"), "users/stu/tasks/t1")));
    await assertSucceeds(getDoc(doc(as("stu"), "users/stu/wellness/w1")));
  });
  test("nobody else reads them — not other students, professors, Guidance or anonymous", async () => {
    for (const who of ["stu2", "prof", "guide"]) {
      await assertFails(getDoc(doc(as(who), "users/stu")));
      await assertFails(getDoc(doc(as(who), "users/stu/tasks/t1")));
      await assertFails(getDoc(doc(as(who), "users/stu/wellness/w1")));
    }
    await assertFails(getDoc(doc(anon(), "users/stu/tasks/t1")));
  });
  test("sign-up can create Student/Professor but never Guidance", async () => {
    await assertSucceeds(setDoc(doc(as("new1"), "users/new1"), { name: "N", role: "Student" }));
    await assertSucceeds(setDoc(doc(as("new2"), "users/new2"), { name: "N", role: "Professor" }));
    await assertFails(setDoc(doc(as("new3"), "users/new3"), { name: "N", role: "Guidance" }));
    await assertFails(setDoc(doc(as("new4"), "users/someoneElse"), { name: "N", role: "Student" }));
  });
  test("role can't be changed from the client", async () => {
    await assertSucceeds(updateDoc(doc(as("stu"), "users/stu"), { name: "Mika R." }));
    await assertFails(updateDoc(doc(as("stu"), "users/stu"), { role: "Guidance" }));
    await assertFails(updateDoc(doc(as("stu"), "users/stu"), { role: "Professor" }));
  });
  test("only tasks/plans/wellness subcollections are writable", async () => {
    await assertSucceeds(setDoc(doc(as("stu"), "users/stu/plans/current"), { blocks: [] }));
    await assertFails(setDoc(doc(as("stu"), "users/stu/secrets/x"), { a: 1 }));
    await assertFails(setDoc(doc(as("prof"), "users/stu/tasks/t2"), { title: "injected" }));
  });
});

describe("sections", () => {
  test("only professors create sections they own", async () => {
    await assertSucceeds(setDoc(doc(as("prof"), "sections/s2"), { ownerId: "prof", name: "X", subject: "Y", code: "ABC234" }));
    await assertFails(setDoc(doc(as("stu"), "sections/s3"), { ownerId: "stu", name: "X", subject: "Y", code: "ABC235" }));
    await assertFails(setDoc(doc(as("prof"), "sections/s4"), { ownerId: "prof2", name: "X", subject: "Y", code: "ABC236" }));
  });
  test("codes: any signed-in user can look one up, but not list them", async () => {
    await assertSucceeds(getDoc(doc(as("stu"), "sectionCodes/QCU3A7")));
    await assertFails(getDocs(collection(as("stu"), "sectionCodes")));
    await assertFails(getDoc(doc(anon(), "sectionCodes/QCU3A7")));
  });
  test("another professor can't read or change someone else's section", async () => {
    await assertFails(getDoc(doc(as("prof2"), "sections/s1")));
    await assertFails(updateDoc(doc(as("prof2"), "sections/s1"), { name: "hacked" }));
    await assertFails(setDoc(doc(as("prof2"), "sections/s1/deadlines/d9"), { title: "x" }));
  });
  test("student join request: pending only, for themselves", async () => {
    await assertSucceeds(setDoc(doc(as("stu"), "sections/s1/members/stu"), { uid: "stu", status: "pending", name: "Mika" }));
    await assertFails(setDoc(doc(as("stu2"), "sections/s1/members/stu2"), { uid: "stu2", status: "accepted", name: "Juan" }));
    await assertFails(setDoc(doc(as("stu2"), "sections/s1/members/stu"), { uid: "stu", status: "pending" }));
    await assertFails(setDoc(doc(as("prof2"), "sections/s1/members/prof2"), { uid: "prof2", status: "pending" }));
  });
  test("deadlines: hidden while pending, visible once accepted; students can't accept themselves", async () => {
    const stu = as("stu");
    await setDoc(doc(stu, "sections/s1/members/stu"), { uid: "stu", status: "pending", name: "Mika" });
    await assertFails(getDoc(doc(stu, "sections/s1/deadlines/d1")));
    await assertSucceeds(getDoc(doc(stu, "sections/s1"))); // can see the class card while pending
    await assertFails(updateDoc(doc(stu, "sections/s1/members/stu"), { status: "accepted" }));
    await assertSucceeds(updateDoc(doc(as("prof"), "sections/s1/members/stu"), { status: "accepted", decidedAt: "now" }));
    await assertSucceeds(getDoc(doc(stu, "sections/s1/deadlines/d1")));
    await assertFails(setDoc(doc(stu, "sections/s1/deadlines/d2"), { title: "x" }));
  });
  test("professor can only change status/decidedAt on a request, not the student's details", async () => {
    await setDoc(doc(as("stu"), "sections/s1/members/stu"), { uid: "stu", status: "pending", name: "Mika" });
    await assertFails(updateDoc(doc(as("prof"), "sections/s1/members/stu"), { name: "Someone else" }));
  });
  test("collection-group: a student lists only their own memberships", async () => {
    await setDoc(doc(as("stu"), "sections/s1/members/stu"), { uid: "stu", status: "pending" });
    await assertSucceeds(getDocs(query(collectionGroup(as("stu"), "members"), where("uid", "==", "stu"))));
    await assertFails(getDocs(query(collectionGroup(as("stu"), "members"), where("uid", "==", "stu2"))));
  });
  test("declined student can re-request; accepted student can't delete themselves", async () => {
    await setDoc(doc(as("stu"), "sections/s1/members/stu"), { uid: "stu", status: "pending" });
    await updateDoc(doc(as("prof"), "sections/s1/members/stu"), { status: "declined", decidedAt: "now" });
    await assertSucceeds(updateDoc(doc(as("stu"), "sections/s1/members/stu"), { status: "pending", requestedAt: "later" }));
    await updateDoc(doc(as("prof"), "sections/s1/members/stu"), { status: "accepted" });
    await assertFails(deleteDoc(doc(as("stu"), "sections/s1/members/stu")));
    await assertSucceeds(deleteDoc(doc(as("prof"), "sections/s1/members/stu")));
  });
});

describe("follow-up requests (Guidance)", () => {
  const req = (over = {}) => ({ id: "f2", userId: "stu", name: "Mika", role: "Student", program: "BSIT", summary: "Busy week", status: "New", createdAt: "x", updatedAt: "x", checkId: "c1", ...over });
  test("a student creates their own consented request with summary fields only", async () => {
    await assertSucceeds(setDoc(doc(as("stu"), "followUpRequests/f2"), req()));
    await assertFails(setDoc(doc(as("stu"), "followUpRequests/f3"), req({ id: "f3", userId: "stu2" })));
    await assertFails(setDoc(doc(as("stu"), "followUpRequests/f4"), req({ id: "f4", stress: 9 })));
    await assertFails(setDoc(doc(as("stu"), "followUpRequests/f5"), req({ id: "f5", status: "Resolved" })));
    await assertFails(setDoc(doc(as("guide"), "followUpRequests/f6"), req({ id: "f6", userId: "guide" })));
  });
  test("only Guidance reads the queue; requesters see their own", async () => {
    await assertSucceeds(getDocs(collection(as("guide"), "followUpRequests")));
    await assertFails(getDocs(collection(as("prof"), "followUpRequests")));
    await assertFails(getDoc(doc(as("stu"), "followUpRequests/f1")));
    await assertSucceeds(getDoc(doc(as("stu2"), "followUpRequests/f1")));
  });
  test("only Guidance updates, and only the status", async () => {
    await assertSucceeds(updateDoc(doc(as("guide"), "followUpRequests/f1"), { status: "Contacted", updatedAt: "y" }));
    await assertFails(updateDoc(doc(as("guide"), "followUpRequests/f1"), { summary: "edited" }));
    await assertFails(updateDoc(doc(as("stu2"), "followUpRequests/f1"), { status: "Resolved" }));
    await assertFails(deleteDoc(doc(as("guide"), "followUpRequests/f1")));
  });
});
