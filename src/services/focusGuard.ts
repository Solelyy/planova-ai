/**
 * Focus Guard — optional, on-device attention nudges.
 *
 * Privacy: frames from the camera are analysed in memory by models running in
 * this browser (MediaPipe Face Landmarker + TensorFlow.js COCO-SSD). Nothing is
 * recorded, drawn to storage, or uploaded. The models themselves are downloaded
 * once from public CDNs and only when the user turns the feature on.
 */

import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import type { ObjectDetection } from "@tensorflow-models/coco-ssd";

export type GuardMode = "normal" | "demo";
export type AlertKind = "away" | "eyes" | "phone";

/** How long a condition must persist before a gentle reminder, and the quiet time after one. */
export const THRESHOLDS: Record<GuardMode, Record<AlertKind, number> & { cooldown: number }> = {
  normal: { away: 120_000, eyes: 60_000, phone: 90_000, cooldown: 5 * 60_000 },
  demo: { away: 5_000, eyes: 3_000, phone: 4_000, cooldown: 15_000 },
};

const MEDIAPIPE_VERSION = "1.2.3"; // keep in sync with @mediapipe/tasks-vision in package.json
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const FACE_MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const FACE_EVERY_MS = 200;
const PHONE_EVERY_MS = 1000;
const EYES_CLOSED_SCORE = 0.55;

export class GuardError extends Error {}

export interface Reading {
  face: boolean | null; // null = face model unavailable
  eyesClosed: boolean | null;
  phone: boolean | null; // null = phone model unavailable
}

// Models are cached for the page's lifetime so re-enabling is instant.
let facePromise: Promise<FaceLandmarker> | null = null;
let phonePromise: Promise<ObjectDetection> | null = null;

function loadFace() {
  facePromise ??= (async () => {
    const { FilesetResolver, FaceLandmarker } = await import("@mediapipe/tasks-vision");
    const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
    const options = (delegate: "GPU" | "CPU") => ({
      baseOptions: { modelAssetPath: FACE_MODEL_URL, delegate },
      runningMode: "VIDEO" as const,
      numFaces: 1,
      outputFaceBlendshapes: true,
    });
    try {
      return await FaceLandmarker.createFromOptions(fileset, options("GPU"));
    } catch {
      return await FaceLandmarker.createFromOptions(fileset, options("CPU"));
    }
  })().catch((e) => {
    facePromise = null; // allow a retry later
    throw e;
  });
  return facePromise;
}

function loadPhone() {
  phonePromise ??= (async () => {
    const tf = await import("@tensorflow/tfjs");
    await tf.ready();
    const coco = await import("@tensorflow-models/coco-ssd");
    return coco.load({ base: "lite_mobilenet_v2" });
  })().catch((e) => {
    phonePromise = null;
    throw e;
  });
  return phonePromise;
}

function cameraError(e: unknown): GuardError {
  const name = (e as DOMException)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return new GuardError("Camera permission was denied. You can allow it from the camera icon in your browser’s address bar. The timer keeps working without it.");
  if (name === "NotFoundError" || name === "OverconstrainedError") return new GuardError("No camera was found on this device. The timer keeps working without Focus Guard.");
  if (name === "NotReadableError") return new GuardError("The camera is being used by another app. Close it and try again.");
  return new GuardError("Couldn’t start the camera. The timer keeps working without Focus Guard.");
}

interface Callbacks {
  onReading: (r: Reading) => void;
  onAlert: (kind: AlertKind) => void;
  onClear?: (kind: AlertKind) => void; // an alerted condition went away (face back, eyes open, phone gone)
  onWarning: (message: string) => void;
}

export class FocusGuardSession {
  private stream: MediaStream | null = null;
  private face: FaceLandmarker | null = null;
  private phone: ObjectDetection | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active = false;
  private monitoring = false;
  private lastFaceAt = 0;
  private lastPhoneAt = 0;
  private phoneBusy = false;
  // Measured cost of each detection (ms). On devices without GPU acceleration a single pass can take
  // hundreds of ms, so the cadence adapts to leave most main-thread time for the UI.
  private faceCost = 0;
  private phoneCost = 0;
  private reading: Reading = { face: null, eyesClosed: null, phone: null };
  private since: Record<AlertKind, number | null> = { away: null, eyes: null, phone: null };
  private alerted: Record<AlertKind, boolean> = { away: false, eyes: false, phone: false };
  private lastAlert: Record<AlertKind, number> = { away: 0, eyes: 0, phone: 0 };

  constructor(private video: HTMLVideoElement, private mode: GuardMode, private cb: Callbacks) {}

  /** Opens the camera, then loads the models. Throws GuardError with a user-facing message. */
  async start(onStage?: (stage: "camera" | "models") => void) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new GuardError("Camera access needs a secure page (https:// or localhost). The timer keeps working without Focus Guard.");
    }
    this.active = true;
    onStage?.("camera");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }, audio: false });
    } catch (e) {
      this.stop();
      throw cameraError(e);
    }
    if (!this.active) return this.stop(); // turned off while waiting for permission
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play().catch(() => undefined);

    onStage?.("models");
    const [face, phone] = await Promise.allSettled([loadFace(), loadPhone()]);
    if (!this.active) return;
    if (face.status === "rejected" && phone.status === "rejected") {
      this.stop();
      throw new GuardError("Couldn’t load the on-device models (they download once, about 25 MB — check your connection). The timer keeps working.");
    }
    this.face = face.status === "fulfilled" ? face.value : null;
    this.phone = phone.status === "fulfilled" ? phone.value : null;
    if (!this.face) this.cb.onWarning("Face detection couldn’t load — only phone reminders are active.");
    if (!this.phone) this.cb.onWarning("Phone detection couldn’t load — only presence and eye reminders are active.");
    this.loop();
  }

  setMode(mode: GuardMode) {
    this.mode = mode;
    this.resetEpisodes();
  }

  /** Reminders only while a focus session is actually running. */
  setMonitoring(on: boolean) {
    if (on === this.monitoring) return;
    this.monitoring = on;
    this.resetEpisodes();
  }

  stop() {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
    }
  }

  private resetEpisodes() {
    this.since = { away: null, eyes: null, phone: null };
    this.alerted = { away: false, eyes: false, phone: false };
  }

  private loop = () => {
    if (!this.active) return;
    const t = performance.now();
    if (this.video.readyState >= 2 && this.video.videoWidth > 0) {
      if (this.face && t - this.lastFaceAt >= Math.max(FACE_EVERY_MS, this.faceCost * 3)) {
        this.lastFaceAt = t;
        try {
          const res = this.face.detectForVideo(this.video, t);
          this.faceCost = performance.now() - t;
          const present = res.faceLandmarks.length > 0;
          let eyesClosed: boolean | null = null;
          if (present) {
            const cats = res.faceBlendshapes?.[0]?.categories ?? [];
            const score = (n: string) => cats.find((c) => c.categoryName === n)?.score ?? 0;
            eyesClosed = score("eyeBlinkLeft") > EYES_CLOSED_SCORE && score("eyeBlinkRight") > EYES_CLOSED_SCORE;
          }
          this.reading = { ...this.reading, face: present, eyesClosed };
        } catch {
          // skip this frame
        }
      }
      if (this.phone && !this.phoneBusy && t - this.lastPhoneAt >= Math.max(PHONE_EVERY_MS, this.phoneCost * 4)) {
        this.lastPhoneAt = t;
        this.phoneBusy = true;
        const p0 = performance.now();
        this.phone
          .detect(this.video, 6, 0.45)
          .then((preds) => { this.phoneCost = performance.now() - p0; this.reading = { ...this.reading, phone: preds.some((p) => p.class === "cell phone") }; })
          .catch(() => undefined)
          .finally(() => { this.phoneBusy = false; });
      }
      this.cb.onReading(this.reading);
      this.evaluate(Date.now());
    }
    // Yield to the UI between passes: at least 200 ms, more when detection is slow on this device.
    this.timer = setTimeout(this.loop, Math.max(FACE_EVERY_MS, this.faceCost * 2));
  };

  /** The user responded to a reminder: the quiet period starts now. */
  acknowledge(kind: AlertKind) {
    this.lastAlert[kind] = Date.now();
  }

  /** Is the condition behind a reminder still happening right now? */
  isActive(kind: AlertKind) {
    return this.conditions()[kind];
  }

  private conditions(): Record<AlertKind, boolean> {
    return {
      away: this.reading.face === false,
      eyes: this.reading.face === true && this.reading.eyesClosed === true,
      phone: this.reading.phone === true,
    };
  }

  private evaluate(now: number) {
    const th = THRESHOLDS[this.mode];
    const conditions = this.conditions();
    (Object.keys(conditions) as AlertKind[]).forEach((kind) => {
      if (!conditions[kind] || !this.monitoring) {
        if (this.alerted[kind] && this.monitoring) this.cb.onClear?.(kind);
        this.since[kind] = null;
        this.alerted[kind] = false;
        return;
      }
      this.since[kind] ??= now;
      if (!this.alerted[kind] && now - this.since[kind] >= th[kind] && now - this.lastAlert[kind] >= th.cooldown) {
        this.alerted[kind] = true;
        this.lastAlert[kind] = now;
        this.cb.onAlert(kind);
      }
    });
  }
}
