/**
 * Firebase configuration from VITE_FIREBASE_* env vars (.env.local, never committed).
 * No SDK import here, so checking CLOUD costs nothing when Firebase isn't configured.
 * When any required value is missing, Planova runs in local mode (localStorage only).
 */

const env: Record<string, string | undefined> = (typeof import.meta !== "undefined" && (import.meta as { env?: Record<string, string> }).env) || {};

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};

/** Local Firebase emulators (Auth :9099, Firestore :8080) for development and rules tests. */
export const useEmulators = env.VITE_FIREBASE_USE_EMULATORS === "true";

/** Cloud mode = Firebase Auth + Firestore. Requires the core web-app config values. */
export const CLOUD = Boolean(firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId && firebaseConfig.appId);
