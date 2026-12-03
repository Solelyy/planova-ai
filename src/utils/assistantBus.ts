/** Lets any screen open the floating assistant with a prompt (e.g. "Adjust my schedule" → replan preview). */
const EVENT = "planova:assistant";

export function openAssistant(prompt?: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { prompt } }));
}

export function onOpenAssistant(handler: (prompt?: string) => void) {
  const listener = (e: Event) => handler((e as CustomEvent<{ prompt?: string }>).detail?.prompt);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
