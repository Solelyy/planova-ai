# Planova AI

**Plan smarter. Rest better.** A workload-aware academic planner for the QCU community — students, professors and the Guidance office.
Built with React 19, Vite, TypeScript, Tailwind CSS v4, FullCalendar, Lucide, Google Gemini (optional), TensorFlow.js COCO-SSD + MediaPipe Face Landmarker (on-device), and a PWA service worker.

> **Hackathon build.** Everything runs in the browser with no keys and no server. Data is saved in the browser's `localStorage`. See [What's real vs. local](#whats-real-vs-local).

## Quick start

Requirements: Node.js 22+ and pnpm (any version that reads lockfile v9 — pnpm 9, 10 or later).

```bash
pnpm install
pnpm dev        # http://localhost:8443  (PORT env var overrides)
pnpm build      # production build in dist/
pnpm preview    # serve the production build (PWA + offline work here, not in dev)
```

## Demo accounts

Use the **Demo accounts** buttons on the login screen, or type the credentials. All demo passwords are `demo1234`.

| Role | Email | Lands on |
| --- | --- | --- |
| Student | `mika.reyes@qcu.edu.ph` | Dashboard |
| Professor | `carlo.santos@qcu.edu.ph` | Dashboard (with **My students**) |
| Guidance | `ana.villanueva@qcu.edu.ph` | Follow-up Requests |

Demo classmates (Janelle Cruz, Paolo Garcia, Nina Ramos, …) also use `demo1234`.

**Demo section code: `QCU3A7`** (Prof. Santos · BSIT 3A · IT Capstone). A second section uses `DBS2B9`.

### Try the cross-account flow (one browser)

1. **Professor** → My Sections → *Post a deadline* to BSIT 3A.
2. Log out → **Student** → My Classes → join with `QCU3A7` (shows *Pending*).
3. Log out → **Professor** → accept Mika Reyes.
4. Log out → **Student** → the deadline appears → *Add to my plan*.
5. **Student** → Wellness → tick both consent boxes → save a check-in.
6. Log out → **Guidance** → the follow-up request is listed (name, role, program, date, reflection only).

Sign-up offers Student or Professor only; Guidance accounts are provisioned. Google sign-in is simulated locally and asks new users to complete their profile.

## Gemini (optional)

Without a key, the planner, the "Can I take this on?" check and the AI assistant use built-in rule-based logic — every feature works.

To enable Gemini:

1. Create a key at <https://aistudio.google.com/apikey> (any format is accepted, including `AQ.…`).
2. In Planova: **Settings → Gemini API Key → Save**. The key is stored only in this browser and is sent only to `generativelanguage.googleapis.com` in the `x-goog-api-key` header.
3. Click **Load models from Gemini** to fetch the exact model IDs your key can use, pick a primary model and fallbacks.

When a model returns 429 / `RESOURCE_EXHAUSTED`, Planova tries the next model; when all are used up it says *"Daily Gemini limit reached, using offline mode"* and continues offline until the quota resets (midnight Pacific time, shown in your local time). Every AI change is a preview — nothing is saved until you press **Apply**, and applied changes can be undone.

## What's real vs. local

| Area | Status |
| --- | --- |
| Accounts, roles, sections, tasks, plans, wellness, follow-ups | **localStorage** (per browser). Works across demo accounts in the same browser; not shared between devices. Demo passwords are stored in plain text locally — demo only. |
| Firebase Auth / Firestore | **Not wired.** No Firebase code or config is required; the app never calls Firebase. |
| Google sign-in | **Simulated** locally (no OAuth). |
| Google Classroom | **Prototype**: connect/sync imports sample coursework. Manual entry always works. |
| Gemini | **Real** when a key is added (browser → Google API directly). |
| Focus Guard | **Real**, 100% on-device. Camera frames are analysed in memory; nothing is recorded or uploaded. Models (~25 MB) download from jsDelivr / Google Storage on first use and are cached. |
| Notifications / reminders | **Real** browser notifications while the app is open (no push server). |
| PWA | **Real**: installable, offline app shell (`public/manifest.json`, `public/sw.js`). |

Because data lives in one browser's storage, role separation is enforced by the UI and the data layer (e.g. Guidance can only read consented follow-up requests), not by a server. Use real Firebase security rules before storing real student data.

## Privacy

- Guidance sees only follow-up requests where the person **both** consented to share **and** asked for a follow-up: name, role, program, date, reflection summary, status. No scores, tasks, schedules or risk scores.
- Professors see roster profile fields (name, program, section, year level) — never students' tasks, schedules or wellness data.
- The AI assistant receives the signed-in user's own planning data; professors additionally get roster counts/names. Wellness check-ins are never sent.
- `.env*` files are git-ignored; no keys are committed.

## Deploy (Vercel)

`vercel.json` is included (Vite preset, `pnpm build` → `dist/`, SPA rewrite to `index.html` for extension-less paths, no-cache headers for `sw.js`, long-cache for hashed assets, `Permissions-Policy: camera=(self)`).

```bash
npm i -g vercel
vercel            # preview deployment
vercel --prod     # production
```

Or import the repository at <https://vercel.com/new> (the app is at the repository root; the defaults from `vercel.json` apply). No environment variables are required.

Camera (Focus Guard), **Install app**, service worker and notifications require a secure context: they work on the HTTPS Vercel URL and on `http://localhost`, but **not** on plain-HTTP LAN addresses such as `http://192.168.x.x:8443`.

After each deploy that changes `public/sw.js`, bump `VERSION` in that file so old caches are cleared.

## Project structure

```
src/
  App.tsx               hash routing + role route guard (+ #/join/CODE invite links)
  pages/                Auth, Dashboard, CalendarPage, FocusStudio, Wellness, Classes, Sections, Requests, Profile, Settings
  components/           UI pieces (cards, modals, assistant, plan modal, roster, Focus Guard settings…)
  services/
    store.ts            localStorage state, auth, sections, wellness, undo
    scheduler.ts        workload, conflicts, rule-based planner, parsers
    ai.ts               Gemini calls (strict JSON) + fallback chain
    geminiModels.ts     model list, fallback order, per-model quota tracking
    assistant.ts        assistant engine (offline + Gemini), previews, apply/undo
    focus.ts            Pomodoro engine     focusGuard.ts  on-device detection
    classroom.ts        Classroom prototype reminders.ts   browser reminders
public/                 manifest.json, sw.js, icons
```
