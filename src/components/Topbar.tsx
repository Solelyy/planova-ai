import { useEffect, useRef, useState } from "react";
import type { Page, User } from "../types";
import { initials, useFocusTimer } from "../services/store";
import { remainingMs } from "../services/focus";
import useNow from "../utils/useNow";
import { useCloudStatus } from "../services/cloud";
import Icon from "./Icon";

export default function Topbar({ user, page, setPage, logout }: { user: User; page: Page; setPage: (p: Page) => void; logout: () => void }) {
  const [menu, setMenu] = useState(false);
  const cloud = useCloudStatus();
  const focus = useFocusTimer();
  const focusRunning = focus.status === "running";
  const now = useNow(focusRunning ? 1000 : 60_000);
  const left = Math.ceil(remainingMs(focus, now) / 1000);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  return (
    <header className="topbar" ref={ref}>
      <div>
        <span className="eyebrow">{user.role} workspace</span>
        <h1>{page}</h1>
      </div>
      <div className="top-actions">
        {focusRunning && page !== "Focus Studio" && (
          <button className={`focus-pill ${focus.mode}`} onClick={() => setPage("Focus Studio")} title="Open Focus Studio">
            <Icon name="timer" size={14} /> {focus.mode === "focus" ? "Focus" : "Break"} {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
          </button>
        )}
        {cloud.error && online && <span className="offline-pill sync-error" title={cloud.error}>Sync issue</span>}
        {!online && <span className="offline-pill" title="Changes are saved on this device and Planova uses its offline planner.">Offline</span>}
        <button className="icon-btn" aria-label="Notifications"><Icon name="bell" /></button>
        <button className="user-menu-button" onClick={() => setMenu(!menu)}>
          <span className="avatar small">{initials(user.name)}</span>
          <span>{user.name}</span>
          <Icon name="arrow" size={15} />
        </button>
      </div>
      {menu && (
        <div className="profile-menu">
          <button onClick={() => { setPage("Profile"); setMenu(false); }}><Icon name="user" /> Profile</button>
          <button onClick={() => { setPage("Settings"); setMenu(false); }}><Icon name="settings" /> Settings</button>
          <button onClick={logout}><Icon name="logout" /> Log out</button>
        </div>
      )}
    </header>
  );
}
