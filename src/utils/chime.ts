/**
 * All sounds are synthesized with Web Audio — no audio files. Browsers only let
 * an AudioContext play after a user gesture, so `unlockAudio()` is called from
 * clicks (Start focus, Focus Guard consent, Test sound); later sounds triggered
 * by timers or detections then play normally, even in a background tab.
 */

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx ??= new Ctor();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** Call from a click handler: creates/resumes the context and plays a silent blip so later sounds aren't blocked. */
export function unlockAudio() {
  const c = getCtx();
  if (!c) return;
  try {
    const buffer = c.createBuffer(1, 1, 22050);
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.connect(c.destination);
    src.start(0);
  } catch {
    // ignore
  }
}

interface Note {
  freq: number;
  at: number; // seconds after now
  attack: number;
  decay: number; // time to fade out
  peak: number;
  type?: OscillatorType;
}

function playNotes(notes: Note[]) {
  const c = getCtx();
  if (!c) return;
  try {
    const now = c.currentTime + 0.02;
    for (const n of notes) {
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = n.type ?? "sine";
      osc.frequency.value = n.freq;
      const t = now + n.at;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(n.peak, t + n.attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + n.attack + n.decay);
      osc.connect(gain).connect(c.destination);
      osc.start(t);
      osc.stop(t + n.attack + n.decay + 0.05);
    }
  } catch {
    // audio unavailable — silent
  }
}

/** Soft two-note chime for timer transitions. Safe to call anywhere. */
export function playChime() {
  playNotes([
    { freq: 659.25, at: 0, attack: 0.03, decay: 1.07, peak: 0.18 },
    { freq: 880, at: 0.22, attack: 0.03, decay: 1.07, peak: 0.18 },
  ]);
}

export type ReminderTone = "away" | "eyes" | "phone";

// ---------- Focus Guard reminder tones (clearly audible) ----------

let compressor: DynamicsCompressorNode | null = null;

/** Shared limiter so loud, layered tones don't clip. */
function output(c: AudioContext): AudioNode {
  if (!compressor || compressor.context !== c) {
    compressor = c.createDynamicsCompressor();
    // Acts only near full scale (a limiter), so a 0.8 signal stays ~0.8 and 1.0 peaks can't clip.
    compressor.threshold.value = -3;
    compressor.knee.value = 3;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.2;
    compressor.connect(c.destination);
  }
  return compressor;
}

interface Tone {
  freq: number;
  at: number; // seconds after start
  dur: number; // 0.4–0.6 s
  bright: OscillatorType; // layered with a sine for body
  attack?: number;
}

export type StopSound = () => void;
const noop: StopSound = () => {};

/** Sine + brighter wave per note, flat sustain, short release; master gain → compressor. Returns a stop function. */
function playTones(tones: Tone[], gain: number): StopSound {
  const c = getCtx();
  if (!c) return noop;
  const oscillators: OscillatorNode[] = [];
  try {
    const master = c.createGain();
    master.gain.value = gain;
    master.connect(output(c));
    const start = c.currentTime + 0.03;
    for (const tone of tones) {
      const t = start + tone.at;
      const attack = tone.attack ?? 0.015;
      const env = c.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(1, t + attack);
      env.gain.setValueAtTime(1, t + tone.dur - 0.12);
      env.gain.exponentialRampToValueAtTime(0.0001, t + tone.dur);
      env.connect(master);
      ([["sine", 0.6], [tone.bright, tone.bright === "square" ? 0.18 : 0.4]] as [OscillatorType, number][]).forEach(([type, level]) => {
        const osc = c.createOscillator();
        const mix = c.createGain();
        osc.type = type;
        osc.frequency.value = tone.freq;
        mix.gain.value = level;
        osc.connect(mix).connect(env);
        osc.start(t);
        osc.stop(t + tone.dur + 0.05);
        oscillators.push(osc);
      });
    }
    // Quick 50 ms fade so stopping mid-note doesn't click.
    return () => {
      try {
        const now = c.currentTime;
        master.gain.cancelScheduledValues(now);
        master.gain.setValueAtTime(master.gain.value, now);
        master.gain.linearRampToValueAtTime(0, now + 0.05);
        oscillators.forEach((o) => { try { o.stop(now + 0.06); } catch { /* already stopped */ } });
      } catch {
        // ignore
      }
    };
  } catch {
    return noop; // audio unavailable — silent
  }
}

/** Repeat a pattern `times` times with `gap` seconds between repetitions. */
const repeat = (pattern: Omit<Tone, "at">[], step: number, times: number, gap: number): Tone[] => {
  const span = pattern.length * step;
  return Array.from({ length: times }, (_, r) => pattern.map((p, i) => ({ ...p, at: r * (span + gap) + i * step }))).flat();
};

/**
 * Distinct Focus Guard reminders in the 800–1500 Hz range (cuts through room noise).
 * `volume` is 0–1; ~0.8 by default, 1.0 in Demo mode.
 */
export function playReminderTone(kind: ReminderTone, volume = 0.8, times?: number): StopSound {
  const gain = Math.min(1, Math.max(0, volume));
  if (gain <= 0) return noop;
  if (kind === "away") {
    // two rising notes (A5 → D6), ×3
    return playTones(repeat([{ freq: 880, dur: 0.45, bright: "triangle" }, { freq: 1174.66, dur: 0.45, bright: "triangle" }], 0.5, times ?? 3, 0.3), gain);
  }
  if (kind === "eyes") {
    // slower, lower falling chime (B5 → G#5) with a softer attack, ×2
    return playTones(repeat([{ freq: 987.77, dur: 0.6, bright: "triangle", attack: 0.06 }, { freq: 830.61, dur: 0.6, bright: "triangle", attack: 0.06 }], 0.7, times ?? 2, 0.45), gain);
  }
  // bright double ping (F6), ×3
  return playTones(repeat([{ freq: 1396.91, dur: 0.4, bright: "square" }, { freq: 1396.91, dur: 0.4, bright: "square" }], 0.48, times ?? 3, 0.35), gain);
}

/**
 * System notification if permission is granted. Prefers the service worker
 * (required on Android Chrome), falls back to the Notification constructor.
 */
export async function notify(title: string, body: string, tag?: string) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return false;
    const options: NotificationOptions = { body, tag, icon: "/icon-192.png", badge: "/icon-192.png" };
    const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (reg) await reg.showNotification(title, options);
    else {
      const n = new Notification(title, options);
      n.onclick = () => { window.focus(); emitNotificationClick(tag); n.close(); };
    }
    return true;
  } catch {
    return false;
  }
}

// ---------- notification clicks ----------

const CLICK_EVENT = "planova:notification-click";
const emitNotificationClick = (tag?: string) => window.dispatchEvent(new CustomEvent(CLICK_EVENT, { detail: { tag } }));

// Service-worker notifications report clicks back to the page via postMessage (see public/sw.js).
if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    if (e.data?.type === "notification-click") emitNotificationClick(e.data.tag);
  });
}

/** Run `handler` when the user clicks one of Planova's notifications (tag included). */
export function onNotificationClick(handler: (tag?: string) => void) {
  const listener = (e: Event) => handler((e as CustomEvent<{ tag?: string }>).detail?.tag);
  window.addEventListener(CLICK_EVENT, listener);
  return () => window.removeEventListener(CLICK_EVENT, listener);
}
