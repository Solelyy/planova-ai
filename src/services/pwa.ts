import { useSyncExternalStore } from "react";

/**
 * Captures the browser's install prompt as early as possible (imported from main.tsx)
 * so the Settings "Install app" button can trigger it later.
 */

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

let deferred: InstallPromptEvent | null = null;
let installed = typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    deferred = null;
    notify();
  });
}

let snapshot = { canPrompt: false, installed: !!installed };
function getSnapshot() {
  if (snapshot.canPrompt !== !!deferred || snapshot.installed !== !!installed) snapshot = { canPrompt: !!deferred, installed: !!installed };
  return snapshot;
}

export function useInstallState() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot,
    getSnapshot,
  );
}

/** Returns "prompted" when the native prompt was shown, otherwise "manual" (show instructions). */
export async function promptInstall(): Promise<"accepted" | "dismissed" | "manual"> {
  if (!deferred) return "manual";
  const event = deferred;
  deferred = null;
  notify();
  await event.prompt();
  const choice = await event.userChoice;
  return choice.outcome;
}
