import { lazy, Suspense, useCallback, useEffect, useState, type ReactElement } from "react";
import type { Page } from "./types";
import { canAccess, firstPage, hashToPage, pageToHash } from "./routes";
import { logout as storeLogout, useAppState, useCurrentUser } from "./services/store";
import { useReminders } from "./services/reminders";
import { useFocusTicker } from "./services/focus";
import { CLOUD } from "./services/firebaseConfig";
import { cloudLogout, startCloud, useCloudStatus } from "./services/cloud";
import Logo from "./components/Logo";
import AIAssistant from "./components/AIAssistant";
import BottomNav from "./components/BottomNav";
import Sidebar from "./components/Sidebar";
import Topbar from "./components/Topbar";
import Auth from "./pages/Auth";
import Classes, { JOIN_CODE_KEY } from "./pages/Classes";
import Dashboard from "./pages/Dashboard";
import FocusStudio from "./pages/FocusStudio";
import Profile from "./pages/Profile";
import Requests from "./pages/Requests";
import Sections from "./pages/Sections";
import Settings from "./pages/Settings";
import Wellness from "./pages/Wellness";

/** Invite links look like "#/join/QCU3A7": remember the code and route to My Classes. */
function readHash(): Page | null {
  const join = window.location.hash.match(/^#\/join\/([A-Za-z0-9]{6})/);
  if (join) {
    try {
      sessionStorage.setItem(JOIN_CODE_KEY, join[1].toUpperCase());
    } catch {
      // storage blocked: the student can still paste the code
    }
    return "My Classes";
  }
  return hashToPage(window.location.hash);
}

// FullCalendar is large: load the Calendar page only when it's opened.
const CalendarPage = lazy(() => import("./pages/CalendarPage"));

export default function App() {
  const { pendingGoogle } = useAppState();
  const user = useCurrentUser();
  const cloud = useCloudStatus();
  useEffect(() => { if (CLOUD) startCloud(); }, []);
  useReminders(user);
  useFocusTicker(user);
  const [hashPage, setHashPage] = useState<Page | null>(readHash);
  const [joinNonce, setJoinNonce] = useState(0);

  useEffect(() => {
    const onHash = () => {
      if (window.location.hash.startsWith("#/join/")) setJoinNonce((n) => n + 1);
      setHashPage(readHash());
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // A join link opened before logging in: take students to My Classes once they're in.
  useEffect(() => {
    if (!user) return;
    let code: string | null = null;
    try {
      code = sessionStorage.getItem(JOIN_CODE_KEY);
      if (code && user.role !== "Student") sessionStorage.removeItem(JOIN_CODE_KEY);
    } catch {
      // ignore
    }
    if (code && user.role === "Student") setHashPage("My Classes");
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Route guard: unknown or forbidden pages fall back to the role's home page.
  const page: Page | null = user ? (hashPage && canAccess(user.role, hashPage) ? hashPage : firstPage(user.role)) : null;

  useEffect(() => {
    if (!user) {
      if (window.location.hash) history.replaceState(null, "", window.location.pathname + window.location.search);
      return;
    }
    const target = pageToHash(page!);
    if (window.location.hash !== target) history.replaceState(null, "", target);
    if (hashPage !== page) setHashPage(page);
  }, [user, page, hashPage]);

  const setPage = useCallback((next: Page) => {
    window.location.hash = pageToHash(next);
    window.scrollTo({ top: 0 });
  }, []);

  const logout = useCallback(() => {
    if (CLOUD) void cloudLogout();
    else storeLogout();
    setHashPage(null);
  }, []);

  if (!cloud.ready) {
    return <div className="cloud-splash"><Logo /><span className="spinner" /><small>Connecting to Planova…</small></div>;
  }
  if (!user) return <Auth key={pendingGoogle ? "pending" : "fresh"} pendingGoogle={pendingGoogle} />;

  let content: ReactElement;
  switch (page) {
    case "Dashboard": content = <Dashboard user={user} setPage={setPage} />; break;
    case "Calendar": content = <CalendarPage role={user.role} setPage={setPage} />; break;
    case "Focus Studio": content = <FocusStudio />; break;
    case "Wellness": content = <Wellness user={user} />; break;
    case "My Classes": content = <Classes />; break;
    case "My Sections": content = <Sections />; break;
    case "Follow-up Requests": content = <Requests />; break;
    case "Profile": content = <Profile user={user} />; break;
    default: content = <Settings user={user} logout={logout} />;
  }

  return (
    <div className="app-shell">
      <Sidebar user={user} page={page} setPage={setPage} logout={logout} />
      <div className="main-shell">
        <Topbar user={user} page={page} setPage={setPage} logout={logout} />
        <main className="content" key={`${page}-${joinNonce}`}><Suspense fallback={<div className="page-loading"><span className="spinner" /></div>}>{content}</Suspense></main>
      </div>
      {user.role !== "Guidance" && <AIAssistant />}
      <BottomNav role={user.role} page={page} setPage={setPage} />
    </div>
  );
}
