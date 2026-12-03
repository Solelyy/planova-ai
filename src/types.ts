export type Role = "Student" | "Professor" | "Guidance";

export type Page =
  | "Dashboard"
  | "Calendar"
  | "Focus Studio"
  | "Wellness"
  | "My Classes"
  | "My Sections"
  | "Follow-up Requests"
  | "Profile"
  | "Settings";

export interface User {
  id: string;
  name: string;
  email: string;
  password?: string; // local demo auth only; never synced anywhere
  role: Role;
  provider: "password" | "google";
  profileComplete: boolean;
  // Student
  program?: string;
  yearLevel?: string;
  section?: string;
  // Professor
  department?: string;
  handledSections?: string;
  // Guidance
  office?: string;
  position?: string;
  createdAt: string;
}

export const TASK_TYPES = [
  "Assignment",
  "Exam",
  "Project",
  "Quiz",
  "Reading",
  "Class deadline",
  "Class session",
  "Grading",
  "Class prep",
  "Meeting",
  "Work",
  "Event",
  "Personal",
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export type Priority = "High" | "Medium" | "Low";

export interface Task {
  id: string;
  ownerId: string;
  title: string;
  type: TaskType;
  deadline: string; // "YYYY-MM-DDTHH:mm" local time
  estHours: number;
  priority: Priority;
  progress: number; // 0–100
  notes?: string;
  source?: "manual" | "classroom" | "section";
  externalId?: string;
  sourceStatus?: "removed"; // its class deadline was removed by the professor
  createdAt: string;
  updatedAt: string;
}

/** A scheduled work session for a task inside the user's free time. */
export interface PlanBlock {
  id: string;
  taskId: string;
  title: string;
  start: string; // "YYYY-MM-DDTHH:mm" local
  end: string;
  reason?: string;
  done?: boolean;
}

export type PlanSource = "gemini" | "rules";

export interface Plan {
  ownerId: string;
  blocks: PlanBlock[];
  source: PlanSource;
  summary: string;
  approvedAt: string;
}

/** A professor's class section students can join with an invite code. */
export interface Section {
  id: string;
  ownerId: string; // professor
  name: string; // e.g. "BSIT 3A"
  subject: string; // e.g. "IT Capstone"
  code: string; // 6-char invite code
  createdAt: string;
}

export type MembershipStatus = "pending" | "accepted" | "declined";

export interface Membership {
  id: string;
  sectionId: string;
  studentId: string;
  status: MembershipStatus;
  requestedAt: string;
  decidedAt?: string;
}

/** A deadline a professor posts to a section. Students add it to their own plan as a task. */
export type DeadlineKind = "exam" | "quiz" | "assignment" | "project";

export interface PostedDeadline {
  id: string;
  sectionId: string;
  title: string;
  due: string; // "YYYY-MM-DDTHH:mm" local (start time for exams/quizzes)
  endsAt?: string; // optional end time
  kind?: DeadlineKind;
  notes?: string;
  createdAt: string;
  updatedAt?: string;
}

/** A private, non-diagnostic self check-in. Never leaves the owner's data unless they consent. */
export interface WellnessCheck {
  id: string;
  userId: string;
  energy: number; // 1–10
  stress: number;
  sleep: number;
  workload: number;
  reflection: string;
  shared: boolean; // consented to share the reflection summary
  followUp: boolean; // asked Guidance to follow up (only possible when shared)
  createdAt: string;
}

export type FollowUpStatus = "New" | "Contacted" | "Resolved";

/**
 * What Guidance can see — a consented snapshot only: who, role, program, when and
 * the reflection summary. No scores, tasks, schedules or plans.
 */
export interface FollowUpRequest {
  id: string;
  checkId: string;
  userId: string;
  name: string;
  role: Role;
  program: string;
  summary: string;
  createdAt: string;
  status: FollowUpStatus;
  updatedAt: string;
}

/** Pomodoro state. Running time is derived from `endAt` (wall clock), so it stays accurate in background tabs. */
export interface FocusTimer {
  mode: "focus" | "break";
  status: "idle" | "running" | "paused";
  focusMin: number;
  breakMin: number;
  remainingMs: number; // when idle/paused
  endAt?: number; // epoch ms when running
  taskId?: string;
  pausedFocusMs?: number; // focus time left when a break was started early
}

export interface FocusLogEntry {
  id: string;
  userId: string;
  kind: "focus" | "break";
  minutes: number;
  taskId?: string;
  endedAt: string;
}

export type ClassroomStatus = "disconnected" | "connecting" | "connected";

export interface Prefs {
  geminiKey: string;
  geminiModel: string; // primary model ID ("" = built-in default)
  geminiFallbacks: string[]; // tried in order when the previous model hits its limit
  notifications: boolean;
  workingDays: number[]; // 0 = Sunday … 6 = Saturday
  workStart: string; // "HH:mm"
  workEnd: string; // "HH:mm"
  breakMinutes: number;
  classroomStatus: ClassroomStatus;
  classroomLastSync?: string;
  guardSound: boolean; // Focus Guard reminder tones
  guardVolume: number; // 0–100, Normal mode
  guardDemoVolume: number; // 0–100, Demo mode (loud for noisy rooms)
}
