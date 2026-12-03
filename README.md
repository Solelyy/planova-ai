# Planova AI

### AI-Powered Academic Workload Intelligence, Personalized Planning, and Productivity Platform

**Tagline:** Plan smarter. Rest better.

## 1. Project Overview

Planova AI is an academic workload management and productivity platform designed for the Quezon City University (QCU) community. It helps students organize academic responsibilities, manage competing deadlines, assess workload capacity, and maintain personal well-being through intelligent planning and productivity tools.

The platform also supports professors in managing class sections and communicating academic deadlines, while providing the Guidance office with a dedicated dashboard for handling student follow-up requests.

By combining workload-aware scheduling, AI-assisted recommendations, wellness monitoring, and on-device focus assistance, Planova AI aims to promote more manageable academic routines and encourage a healthier balance between academic responsibilities and personal well-being.

## 2. Key Features

### Student Module

- **Personalized Academic Planner** – Organizes academic tasks, deadlines, and schedules through a centralized planning interface.
- **Workload Intelligence** – Evaluates existing commitments, workload distribution, and scheduling conflicts to support more realistic planning.
- **AI-Powered Planning Assistant** – Provides recommendations and planning assistance using Google Gemini, with rule-based fallback functionality.
- **Wellness Check** – Allows students to record personal wellness check-ins and reflect on their well-being.
- **Focus Guard** – Uses on-device camera-based detection to help students maintain focus during study sessions.

### Professor Module

- **Section Management** – Creates and manages class sections.
- **Student Management** – Reviews section rosters and manages student enrollment requests.
- **Academic Deadline Management** – Publishes deadlines and academic tasks for students in assigned sections.

### Guidance Module

- **Guidance Dashboard** – Provides a centralized interface for monitoring student follow-up requests.
- **Follow-up Request Management** – Allows authorized personnel to review requests submitted by students who have explicitly consented to share their information and requested follow-up assistance.

## 3. Technology Stack

| Category                | Technologies                                       |
| ----------------------- | -------------------------------------------------- |
| Frontend                | React 19, Vite, TypeScript                         |
| Styling                 | Tailwind CSS v4                                    |
| UI Components and Icons | Lucide                                             |
| Calendar                | FullCalendar                                       |
| AI Integration          | Google Gemini API (optional)                       |
| Computer Vision         | TensorFlow\.js COCO-SSD, MediaPipe Face Landmarker |
| Local Data Storage      | Browser localStorage                               |
| Progressive Web App     | PWA, Service Worker                                |
| Deployment              | Vercel                                             |

## 4. System Requirements

- Node.js 22 or later
- pnpm 9 or later

## 5. Installation and Setup

Clone the repository and install the project dependencies:

```bash
pnpm install
```

Start the development server:

```bash
pnpm dev
```

The application runs at:

```text
http://localhost:8443
```

The `PORT` environment variable can be configured to override the default port.

### Production Build

Generate the production build:

```bash
pnpm build
```

Preview the production build locally:

```bash
pnpm preview
```

The generated production files are located in the `dist/` directory.

## 6. Demo Accounts

The application provides predefined demonstration accounts for evaluating the different user roles.

All demonstration accounts use the password:

```text
demo1234
```

| Role      | Email                                                          | Default Landing Page |
| --------- | -------------------------------------------------------------- | -------------------- |
| Student   | [mika.reyes@qcu.edu.ph](mailto\:mika.reyes@qcu.edu.ph)         | Dashboard            |
| Professor | [carlo.santos@qcu.edu.ph](mailto\:carlo.santos@qcu.edu.ph)     | Dashboard            |
| Guidance  | [ana.villanueva@qcu.edu.ph](mailto\:ana.villanueva@qcu.edu.ph) | Follow-up Requests   |

Additional demonstration student accounts are available within the application.

**Demo Section Codes:**

- `QCU3A7` – BSIT 3A, IT Capstone
- `DBS2B9` – Additional demonstration section

### Demonstration Workflow

The following workflow demonstrates the interaction between the student and professor modules:

1. Sign in as a professor and publish an academic deadline for the BSIT 3A section.
2. Sign in as a student and request to join the section using the corresponding section code.
3. Return to the professor account and approve the student's enrollment request.
4. Sign in again as the student and access the published deadline.
5. Add the deadline to the student's personal academic plan.
6. Complete a wellness check-in and provide the required consent for a follow-up request.
7. Sign in as Guidance to review the submitted follow-up request.

**Account Registration:** Student and Professor roles are available through registration. Guidance accounts are provisioned separately.

**Google Sign-In:** The current demonstration implements a simulated local sign-in flow. Production OAuth authentication is not yet integrated.

## 7. AI Integration

Planova AI integrates the Google Gemini API to provide AI-assisted academic planning and recommendations.

Gemini integration is optional. When an API key is unavailable or the service reaches its usage quota, the application uses built-in rule-based functionality to maintain core planning and assistant capabilities.

To configure Gemini:

1. Generate an API key through [Google AI Studio](https://aistudio.google.com/apikey).
2. Open **Settings → Gemini API Key** within the application.
3. Enter and save the API key.
4. Use **Load Models from Gemini** to retrieve available models and configure the preferred model and fallback options.

AI-generated changes are presented as previews. Users must explicitly apply proposed changes before they are saved, and applied changes can be undone.

## 8. Implementation and Data Architecture

Planova AI runs in one of two modes. Without configuration it operates entirely on the client side (**local mode**). When the `VITE_FIREBASE_*` variables are set it switches to **cloud mode**: Firebase Authentication and Cloud Firestore with real-time sync across devices.

| Component                           | Implementation Status                                  |
| ----------------------------------- | ------------------------------------------------------ |
| Account and Role Management         | Firebase Auth (cloud mode) · local storage otherwise   |
| Academic Tasks and Personal Plans   | Firestore (cloud mode) · local storage otherwise       |
| Sections and Enrollment             | Firestore (cloud mode) · local storage otherwise       |
| Wellness Check-ins                  | Firestore, owner-only (cloud mode) · local otherwise   |
| Guidance Follow-up Requests         | Firestore (cloud mode) · local storage otherwise       |
| Firebase Authentication / Firestore | Integrated; enabled by `VITE_FIREBASE_*` configuration |
| Google Sign-In                      | Real (Firebase) in cloud mode · simulated locally      |
| Google Gemini API                   | Functional when configured with a valid API key        |
| Focus Guard                         | On-device computer vision processing                   |
| Notifications and Reminders         | Browser notifications                                  |
| Progressive Web App                 | Installable application with offline app-shell support |

**Data Persistence:** In cloud mode, data is stored in Cloud Firestore and synchronized live across devices, with an offline cache. In local mode, data is stored in the browser's `localStorage` and is available across demonstration accounts within the same browser only. Device-only settings (Gemini API key, Focus Guard sound, focus timer) always stay in the browser.

**Focus Guard Privacy:** Camera frames are processed locally in the browser. Video footage is not recorded, stored, or uploaded by the application. Required computer vision models are downloaded on initial use and cached for subsequent sessions.

**Security Consideration:** In cloud mode, access is enforced server-side by `firestore.rules`. In local mode, role-based access is enforced only by the client application, so local mode is intended for demonstration.

### Firebase Cloud Mode Setup

1. Create a Firebase project and add a **Web app**; copy its configuration.
2. **Authentication → Sign-in method:** enable **Email/Password** and **Google**. Under **Authorized domains**, add the deployed domain (for example `planova-ai.vercel.app`).
3. **Firestore Database:** create the database, then deploy the security rules and index:
   ```bash
   npx firebase-tools login
   npx firebase-tools deploy --only firestore:rules,firestore:indexes --project <project-id>
   ```
4. Copy `.env.example` to `.env.local` and fill in the `VITE_FIREBASE_*` values. `.env.local` is excluded from version control.
5. Seed the demonstration data (accounts, roles including Guidance, sections `QCU3A7` and `DBS2B9`, deadlines, follow-ups) with a service-account key from **Project settings → Service accounts → Generate new private key**. Save it as `service-account.json` (excluded from version control):
   ```bash
   GOOGLE_APPLICATION_CREDENTIALS=./service-account.json pnpm seed
   ```
6. The **Guidance** role is assigned only by an administrator (Firestore console or Admin SDK). Clients can never set or change a role.

| Firestore Path                                | Access                                                               |
| --------------------------------------------- | -------------------------------------------------------------------- |
| `users/{uid}`                                 | Owner only; role fixed after sign-up                                 |
| `users/{uid}/tasks`, `/plans`, `/wellness`    | Owner only (not professors, not Guidance)                            |
| `sections/{id}`                               | Owning professor; students who requested to join                     |
| `sectionCodes/{code}`                         | Single-code lookup for signed-in users; no listing                   |
| `sections/{id}/members/{studentUid}`          | Student creates a pending request; professor accepts/declines/removes |
| `sections/{id}/deadlines`                     | Professor writes; accepted students read                             |
| `followUpRequests/{id}`                       | Created with consent (summary only); only Guidance reads and updates status |

Security rules tests run against the Firestore emulator (requires Java 11+): `pnpm test:rules`. Local emulators for development: `pnpm emulators`.

## 9. Privacy and Data Access

Planova AI follows role-based data visibility principles to limit access to information according to each user's responsibilities.

- **Students:** Manage their own academic tasks, schedules, plans, and wellness check-ins.
- **Professors:** Access section rosters and relevant student profile information. Personal student tasks, schedules, and wellness information are not exposed.
- **Guidance Personnel:** Access only follow-up requests for which students have explicitly provided consent and requested assistance.
- **AI Assistant:** Uses the signed-in user's planning information to provide recommendations. Wellness check-in information is excluded from AI requests.

## 10. Deployment

The application is configured for deployment through [Vercel](https://vercel.com/).

The included `vercel.json` configures the Vite production build, SPA routing, caching policies, and camera permissions.

Deployment through the Vercel CLI:

```bash
npm install -g vercel
vercel
vercel --prod
```

Alternatively, import the repository directly through the [Vercel Dashboard](https://vercel.com/new).

No environment variables are required for the default (local mode) demonstration build. To deploy in cloud mode, add the following under **Vercel → Project → Settings → Environment Variables**, then redeploy (Vite embeds them at build time):

| Variable                            | Source                              |
| ----------------------------------- | ----------------------------------- |
| `VITE_FIREBASE_API_KEY`             | Firebase web-app configuration      |
| `VITE_FIREBASE_AUTH_DOMAIN`         | `<project-id>.firebaseapp.com`      |
| `VITE_FIREBASE_PROJECT_ID`          | Firebase project ID                 |
| `VITE_FIREBASE_STORAGE_BUCKET`      | `<project-id>.firebasestorage.app`  |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Firebase web-app configuration      |
| `VITE_FIREBASE_APP_ID`              | Firebase web-app configuration      |

The Firebase web configuration is public by design; data is protected by the Firestore security rules and the authorized domains list.

**Secure Context Requirement:** Camera access, PWA installation, service workers, and browser notifications require HTTPS or a localhost environment. These features are supported on the deployed HTTPS application.

## 11. Project Structure

```text
src/
├── App.tsx
├── pages/
├── components/
└── services/
    ├── store.ts
    ├── scheduler.ts
    ├── ai.ts
    ├── geminiModels.ts
    ├── assistant.ts
    ├── focus.ts
    ├── focusGuard.ts
    ├── reminders.ts
    ├── firebaseConfig.ts
    ├── firebase.ts
    └── cloud.ts

public/
├── manifest.json
├── sw.js
└── icons/

firestore.rules · firestore.indexes.json · firebase.json
scripts/seed.mjs · tests/firestore.rules.test.mjs · .env.example
```

## 12. Project Objective

Planova AI aims to improve how students manage academic responsibilities by making workload planning more intelligent, personal, and sustainable. Through its integrated planning, productivity, wellness, and academic coordination capabilities, the platform seeks to support a more balanced and manageable academic experience within the QCU community.

---

**Planova AI — Plan smarter. Rest better.**
