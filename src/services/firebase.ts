import type { FirebaseApp } from "firebase/app";
import type { Auth } from "firebase/auth";
import type { Firestore } from "firebase/firestore";
import { CLOUD, firebaseConfig, useEmulators } from "./firebaseConfig";

/**
 * Lazily loads the Firebase SDK (separate chunks) only in cloud mode.
 * Firestore uses its persistent IndexedDB cache so the PWA keeps working offline.
 */

export interface FirebaseHandles {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
}

let handles: Promise<FirebaseHandles> | null = null;

export function getFirebase(): Promise<FirebaseHandles> {
  if (!CLOUD) return Promise.reject(new Error("Firebase is not configured"));
  handles ??= (async () => {
    const [{ initializeApp }, authMod, fs] = await Promise.all([import("firebase/app"), import("firebase/auth"), import("firebase/firestore")]);
    const app = initializeApp(firebaseConfig);
    const auth = authMod.getAuth(app);
    let db: Firestore;
    try {
      db = fs.initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }) });
    } catch {
      db = fs.initializeFirestore(app, { ignoreUndefinedProperties: true }); // e.g. private mode without IndexedDB
    }
    if (useEmulators) {
      authMod.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
      fs.connectFirestoreEmulator(db, "127.0.0.1", 8080);
    }
    return { app, auth, db };
  })();
  return handles;
}
