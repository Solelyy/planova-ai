import { daysFromNow, getState, importTasks, updatePrefs, type TaskInput } from "./store";

/**
 * Google Classroom integration — prototype.
 * Without a Google OAuth client ID the connection is simulated and "Sync" imports
 * sample coursework so the flow can be demoed end to end. Manual entry always works.
 */

export const classroomClientId: string | undefined = import.meta.env.VITE_GOOGLE_CLIENT_ID;
export const isClassroomLive = Boolean(classroomClientId);

export async function connectClassroom(): Promise<void> {
  updatePrefs({ classroomStatus: "connecting" });
  // Real OAuth (classroom.coursework.me.readonly) is wired in with Firebase/Google in a later step.
  await new Promise((r) => setTimeout(r, 900));
  updatePrefs({ classroomStatus: "connected" });
}

export function disconnectClassroom() {
  updatePrefs({ classroomStatus: "disconnected", classroomLastSync: undefined });
}

function demoCoursework(): TaskInput[] {
  return [
    { title: "Web Systems: REST API activity", type: "Class deadline", deadline: daysFromNow(3, 23, 59), estHours: 3, priority: "Medium", progress: 0, source: "classroom", externalId: "classroom-demo-websys-api" },
    { title: "Networking 2: Subnetting quiz", type: "Quiz", deadline: daysFromNow(6, 10), estHours: 1.5, priority: "Medium", progress: 0, source: "classroom", externalId: "classroom-demo-net-quiz" },
  ];
}

/** Returns number of new deadlines imported. */
export async function syncClassroom(): Promise<number> {
  const s = getState();
  const prefs = s.prefs[s.sessionUserId ?? ""];
  if (prefs?.classroomStatus !== "connected") throw new Error("Connect Google Classroom first.");
  await new Promise((r) => setTimeout(r, 600));
  const added = importTasks(demoCoursework());
  updatePrefs({ classroomLastSync: new Date().toISOString() });
  return added;
}
