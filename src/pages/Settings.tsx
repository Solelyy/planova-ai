import { useState } from "react";
import type { User } from "../types";
import { updatePrefs, usePrefs } from "../services/store";
import { connectClassroom, disconnectClassroom, syncClassroom } from "../services/classroom";
import { promptInstall, useInstallState } from "../services/pwa";
import { notify } from "../utils/chime";
import Badge from "../components/Badge";
import Button from "../components/Button";
import Card from "../components/Card";
import Icon from "../components/Icon";
import SelectField from "../components/SelectField";
import GeminiModelSettings from "../components/GeminiModelSettings";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

const maskKey = (key: string) => (key.length <= 8 ? "••••" : `${key.slice(0, 4)}••••${key.slice(-4)}`);

export default function Settings({ user, logout }: { user: User; logout: () => void }) {
  const prefs = usePrefs();
  const install = useInstallState();
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [installHelp, setInstallHelp] = useState(false);
  const [classroomMsg, setClassroomMsg] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notifyMsg, setNotifyMsg] = useState<string | null>(null);
  const planner = user.role !== "Guidance";

  // ---- Gemini key: any non-empty format is accepted (AIza…, AQ…, etc.) ----
  const saveKey = () => {
    const key = keyInput.trim();
    if (!key) return setKeyError("Paste a key first.");
    if (/\s/.test(key)) return setKeyError("The key shouldn't contain spaces or line breaks.");
    setKeyError(null);
    updatePrefs({ geminiKey: key });
    setKeyInput("");
  };

  // ---- PWA ----
  const installApp = async () => {
    const result = await promptInstall();
    if (result === "manual") setInstallHelp(true);
  };

  // ---- Classroom ----
  const syncNow = async () => {
    setSyncing(true);
    setClassroomMsg(null);
    try {
      const added = await syncClassroom();
      setClassroomMsg(added ? `Imported ${added} new deadline${added > 1 ? "s" : ""}.` : "Already up to date.");
    } catch (e) {
      setClassroomMsg((e as Error).message);
    } finally {
      setSyncing(false);
    }
  };

  // ---- Notifications ----
  const toggleNotifications = async (on: boolean) => {
    setNotifyMsg(null);
    if (!on) return updatePrefs({ notifications: false });
    if (!("Notification" in window)) {
      updatePrefs({ notifications: true });
      return setNotifyMsg("This browser doesn't support system notifications — reminders will show inside Planova.");
    }
    let permission = Notification.permission;
    if (permission === "default") permission = await Notification.requestPermission();
    if (permission === "denied") {
      updatePrefs({ notifications: false });
      return setNotifyMsg("Notifications are blocked for this site. Allow them in your browser's site settings, then try again.");
    }
    updatePrefs({ notifications: true });
  };

  // ---- Availability ----
  const toggleDay = (day: number) => {
    const days = prefs.workingDays.includes(day) ? prefs.workingDays.filter((d) => d !== day) : [...prefs.workingDays, day];
    updatePrefs({ workingDays: days.sort() });
  };
  const dailyMinutes = minutesOf(prefs.workEnd) - minutesOf(prefs.workStart);
  const hoursError = dailyMinutes <= 0 ? "End time must be after start time." : null;
  const weeklyHours = Math.max(0, (dailyMinutes * prefs.workingDays.length) / 60);

  const classroomTone = prefs.classroomStatus === "connected" ? "green" : prefs.classroomStatus === "connecting" ? "amber" : "gray";
  const classroomLabel = prefs.classroomStatus === "connected" ? "Connected" : prefs.classroomStatus === "connecting" ? "Connecting…" : "Not connected";

  return (
    <div className="page-stack narrow-page">
      <div className="welcome-row"><div><h2>Settings</h2><p>{planner ? "Manage integrations, availability, and your Planova experience." : "Manage your Planova experience."}</p></div></div>
      <div className="settings-list">
        {planner && (
          <Card>
            <div className="settings-icon blue"><Icon name="sparkles" /></div>
            <div className="settings-copy">
              <div><h3>Gemini API Key</h3><p>Connect your own key for AI planning suggestions. Without one, Planova uses its offline rule-based planner.</p></div>
              <form className="key-row" onSubmit={(e) => { e.preventDefault(); saveKey(); }}>
                <input type="password" autoComplete="off" spellCheck={false} placeholder={prefs.geminiKey ? `Replace key (${maskKey(prefs.geminiKey)})` : "Paste API key (including AQ...)"} value={keyInput} onChange={(e) => { setKeyInput(e.target.value); setKeyError(null); }} />
                <Button type="submit">Save</Button>
                {prefs.geminiKey && <Button variant="ghost" onClick={() => updatePrefs({ geminiKey: "" })}>Remove</Button>}
              </form>
              {keyError ? <small className="setting-msg error">{keyError}</small> : <small className="setting-msg">Stored only on this device. Any key format is accepted.</small>}
              {prefs.geminiKey && <GeminiModelSettings />}
            </div>
            <Badge tone={prefs.geminiKey ? "green" : "gray"}>{prefs.geminiKey ? "Saved" : "Not set"}</Badge>
          </Card>
        )}

        <Card>
          <div className="settings-icon purple"><Icon name="download" /></div>
          <div className="settings-copy">
            <h3>Install Planova</h3>
            <p>Add Planova to your home screen for quick, app-like access.</p>
            {installHelp && !install.installed && <small className="setting-msg">Open your browser menu and choose “Install Planova” or “Add to Home Screen”. On iPhone: Share → Add to Home Screen.</small>}
          </div>
          {install.installed ? <Badge tone="green">Installed</Badge> : <Button variant="secondary" onClick={installApp}>Install app</Button>}
        </Card>

        {planner && (
          <Card>
            <div className="settings-icon amber"><Icon name="book" /></div>
            <div className="settings-copy">
              <h3>Google Classroom</h3>
              <p>Bring class deadlines into Planova. Manual entry is always available.</p>
              {prefs.classroomStatus === "connected" && (
                <small className="setting-msg">
                  {classroomMsg ?? (prefs.classroomLastSync ? `Last synced ${new Date(prefs.classroomLastSync).toLocaleString()}` : "Prototype connection — sync imports sample coursework.")}
                  {" · "}<button className="link-button" onClick={() => { disconnectClassroom(); setClassroomMsg(null); }}>Disconnect</button>
                </small>
              )}
            </div>
            <div className="action-row">
              <Badge tone={classroomTone}>{classroomLabel}</Badge>
              {prefs.classroomStatus === "connected"
                ? <Button variant="secondary" icon="refresh" onClick={syncNow} disabled={syncing}>{syncing ? "Syncing…" : "Sync"}</Button>
                : <Button variant="secondary" onClick={() => connectClassroom()} disabled={prefs.classroomStatus === "connecting"}>Connect</Button>}
            </div>
          </Card>
        )}

        <Card>
          <div className="settings-icon green"><Icon name="bell" /></div>
          <div className="settings-copy">
            <h3>Notifications</h3>
            <p>{planner ? "While Planova is open: a reminder 10 minutes before each planned session and on the morning of each deadline." : "Get gentle reminders while Planova is open."}</p>
            {prefs.notifications && typeof Notification !== "undefined" && Notification.permission === "granted" && (
              <small className="setting-msg"><button className="link-button" onClick={async () => setNotifyMsg((await notify("Planova reminders are on", "You’ll get a heads-up before sessions and on deadline mornings.", "test")) ? "Test notification sent." : "Couldn’t show a notification in this browser.")}>Send a test notification</button></small>
            )}
            {notifyMsg && <small className="setting-msg">{notifyMsg}</small>}
          </div>
          <label className="switch" aria-label="Notifications"><input type="checkbox" checked={prefs.notifications} onChange={(e) => toggleNotifications(e.target.checked)} /><i /></label>
        </Card>

        {planner && (
          <Card className="availability-card">
            <div className="settings-icon blue"><Icon name="calendar" /></div>
            <div className="settings-copy">
              <h3>Availability</h3>
              <p>Planova uses this to build realistic schedules. Changes save automatically.</p>
              <div className="form-grid">
                <div className="field">
                  <span>Working days</span>
                  <div className="day-picker">
                    {DAY_ORDER.map((d) => (
                      <button type="button" key={d} className={prefs.workingDays.includes(d) ? "active" : ""} aria-pressed={prefs.workingDays.includes(d)} onClick={() => toggleDay(d)}>{DAYS[d]}</button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <span>Working hours</span>
                  <div className="time-range">
                    <input type="time" value={prefs.workStart} onChange={(e) => e.target.value && updatePrefs({ workStart: e.target.value })} aria-label="Start time" />
                    <em>to</em>
                    <input type="time" value={prefs.workEnd} onChange={(e) => e.target.value && updatePrefs({ workEnd: e.target.value })} aria-label="End time" />
                  </div>
                </div>
                <SelectField label="Default break length" options={[15, 30, 45, 60].map((m) => ({ value: String(m), label: `${m} minutes` }))} value={String(prefs.breakMinutes)} onChange={(v) => updatePrefs({ breakMinutes: Number(v) })} />
                <div className="field">
                  <span>Weekly capacity</span>
                  <div className="capacity-readout">{hoursError ? <small className="setting-msg error">{hoursError}</small> : <><strong>{weeklyHours % 1 ? weeklyHours.toFixed(1) : weeklyHours}h</strong><small>across {prefs.workingDays.length} day{prefs.workingDays.length === 1 ? "" : "s"}</small></>}</div>
                </div>
              </div>
            </div>
          </Card>
        )}

        <Card className="danger-setting">
          <div className="settings-icon red"><Icon name="logout" /></div>
          <div className="settings-copy"><h3>Log out</h3><p>End your current Planova session.</p></div>
          <Button variant="danger" onClick={logout}>Log out</Button>
        </Card>
      </div>
    </div>
  );
}
