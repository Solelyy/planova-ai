import { useEffect, useMemo, useRef, useState } from "react";
import { updatePrefs, useFocusLog, useFocusTimer, useMyTasks, usePrefs } from "../services/store";
import { isFixed, isOpen } from "../services/scheduler";
import {
  clampMinutes, lengthMs, pauseTimer, PRESETS, remainingMs, resetTimer, setDurations, setLinkedTask, startBreakNow, startTimer, switchMode,
} from "../services/focus";
import { FocusGuardSession, GuardError, THRESHOLDS, type AlertKind, type GuardMode, type Reading } from "../services/focusGuard";
import { playReminderTone, unlockAudio } from "../utils/chime";
import useGuardAlarm, { ALARM_TEXT, SAFETY_CAP_MS } from "../utils/useGuardAlarm";
import useNow from "../utils/useNow";
import Badge from "../components/Badge";
import Button from "../components/Button";
import Card from "../components/Card";
import Icon from "../components/Icon";
import SelectField from "../components/SelectField";

type GuardState = "off" | "consent" | "camera" | "models" | "on" | "error";


const fmt = (msLeft: number) => {
  const total = Math.ceil(msLeft / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};
const secs = (ms: number) => (ms >= 60_000 ? `${ms / 60_000} min` : `${ms / 1000} s`);

export default function FocusStudio() {
  const timer = useFocusTimer();
  const prefs = usePrefs();
  const tasks = useMyTasks();
  const log = useFocusLog();
  const running = timer.status === "running";
  const now = useNow(running ? 250 : 5_000);

  // Number inputs keep their own text so typing "4" on the way to "45" isn't clamped mid-edit.
  const [focusInput, setFocusInput] = useState(String(timer.focusMin));
  const [breakInput, setBreakInput] = useState(String(timer.breakMin));
  useEffect(() => { setFocusInput(String(timer.focusMin)); setBreakInput(String(timer.breakMin)); }, [timer.focusMin, timer.breakMin]);
  const commitDurations = () => setDurations(clampMinutes(Number(focusInput), 180), clampMinutes(Number(breakInput), 60));

  const left = remainingMs(timer, now);
  const total = lengthMs(timer);
  const pct = Math.min(100, Math.max(0, (1 - left / total) * 100));
  const openTasks = tasks.filter((t) => !isFixed(t) && isOpen(t));
  const linked = tasks.find((t) => t.id === timer.taskId);

  // ---------- stats ----------
  const stats = useMemo(() => {
    const today = new Date().toDateString();
    const focusToday = log.filter((e) => e.kind === "focus" && new Date(e.endedAt).toDateString() === today);
    const breaksToday = log.filter((e) => e.kind === "break" && new Date(e.endedAt).toDateString() === today);
    const perDay = new Map<string, number>();
    log.filter((e) => e.kind === "focus" && Date.now() - new Date(e.endedAt).getTime() < 7 * 86_400_000).forEach((e) => {
      const d = new Date(e.endedAt).toDateString();
      perDay.set(d, (perDay.get(d) ?? 0) + 1);
    });
    return { sessions: focusToday.length, minutes: focusToday.reduce((s, e) => s + e.minutes, 0), breaks: breaksToday.length, best: Math.max(0, ...perDay.values()) };
  }, [log]);

  // ---------- Focus Guard ----------
  const videoRef = useRef<HTMLVideoElement>(null);
  const sessionRef = useRef<FocusGuardSession | null>(null);
  const [guardOn, setGuardOn] = useState(false); // off by default, never persisted
  const [guard, setGuard] = useState<GuardState>("off");
  const [guardMode, setGuardMode] = useState<GuardMode>("normal");
  const [guardMsg, setGuardMsg] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [reading, setReading] = useState<Reading>({ face: null, eyesClosed: null, phone: null });

  // Each reminder mode keeps its own volume; Demo starts at 100% so it carries in a noisy room.
  const volumeKey = guardMode === "demo" ? "guardDemoVolume" : "guardVolume";
  const volume = prefs[volumeKey];

  // Persistent reminder: repeats until acknowledged, the condition clears, or the 60 s cap pauses the timer.
  const alarm = useGuardAlarm({ sessionRef, soundOn: prefs.guardSound, volume: volume / 100, mode: guardMode, running: running && timer.mode === "focus", onBreak: startBreakNow, onPause: pauseTimer });
  const alarmRef = useRef(alarm);
  alarmRef.current = alarm;
  const [, tick] = useState(0); // re-render each second while a reminder is open (countdown)
  useEffect(() => {
    if (!alarm.active) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [alarm.active]);

  const cameraWanted = guardOn && timer.mode === "focus"; // camera stops during breaks

  useEffect(() => {
    if (!cameraWanted || !videoRef.current) return;
    setWarnings([]);
    setGuardMsg(null);
    const session = new FocusGuardSession(videoRef.current, guardMode, {
      onReading: setReading,
      onWarning: (m) => setWarnings((w) => (w.includes(m) ? w : [...w, m])),
      onAlert: (kind) => alarmRef.current.raise(kind),
      onClear: (kind) => alarmRef.current.clear(kind),
    });
    sessionRef.current = session;
    session
      .start((stage) => setGuard(stage))
      .then(() => { if (sessionRef.current === session) setGuard("on"); })
      .catch((e) => {
        if (sessionRef.current !== session) return;
        setGuard("error");
        setGuardMsg(e instanceof GuardError ? e.message : "Focus Guard stopped unexpectedly. The timer keeps working.");
        setGuardOn(false);
      });
    return () => {
      alarmRef.current.reset();
      session.stop(); // toggled off, break started, or leaving the page
      if (sessionRef.current === session) sessionRef.current = null;
      setReading({ face: null, eyesClosed: null, phone: null });
    };
  }, [cameraWanted]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { sessionRef.current?.setMode(guardMode); }, [guardMode]);
  useEffect(() => { sessionRef.current?.setMonitoring(running && timer.mode === "focus"); }, [running, timer.mode, guard]);
  useEffect(() => { if (!guardOn && guard !== "error") setGuard("off"); }, [guardOn]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleGuard = (on: boolean) => {
    setGuardMsg(null);
    if (on) { unlockAudio(); setGuard("consent"); } // explicit consent first — the camera isn't touched yet
    else { setGuardOn(false); setGuard("off"); }
  };
  const giveConsent = () => { unlockAudio(); setGuardOn(true); setGuard("camera"); };

  const th = THRESHOLDS[guardMode];
  const showVideo = guardOn && timer.mode === "focus";
  const guardBadge = guard === "on"
    ? reading.face === false ? <Badge tone="amber">Away from desk</Badge>
      : reading.phone ? <Badge tone="amber">Phone in frame</Badge>
      : reading.eyesClosed ? <Badge tone="amber">Eyes closed</Badge>
      : reading.face ? <Badge tone="green">Presence detected</Badge>
      : <Badge tone="blue">Watching for presence…</Badge>
    : null;

  return (
    <div className="page-stack">
      <div className="welcome-row">
        <div><h2>Protect your focus</h2><p>One intentional session at a time. Breaks are part of the plan.</p></div>
        <Badge tone={running ? (timer.mode === "focus" ? "green" : "amber") : "blue"}>{running ? (timer.mode === "focus" ? "Focus session active" : "On a break") : timer.status === "paused" ? "Paused" : "Ready when you are"}</Badge>
      </div>
      <div className="focus-grid">
        <Card className="timer-card">
          <div className="mode-tabs">
            <button className={timer.mode === "focus" ? "active" : ""} onClick={() => switchMode("focus")} disabled={running}>Focus</button>
            <button className={timer.mode === "break" ? "active" : ""} onClick={() => switchMode("break")} disabled={running}>Break</button>
          </div>
          <div className={`timer-ring ${running ? "running" : ""} ${timer.mode === "break" ? "is-break" : ""}`} style={{ background: `conic-gradient(${timer.mode === "break" ? "var(--green)" : "var(--amber)"} 0 ${pct}%, #edf0f4 ${pct}%)` }}>
            <div><span>{fmt(left)}</span><small>{timer.mode === "focus" ? "FOCUS TIME" : "BREAK TIME"}</small></div>
          </div>
          <SelectField
            label="Link this session to"
            options={[{ value: "", label: "No task" }, ...openTasks.map((t) => ({ value: t.id, label: `${t.title} · ${t.progress}%` })), ...(linked && !openTasks.includes(linked) ? [{ value: linked.id, label: `${linked.title} (done)` }] : [])]}
            value={timer.taskId ?? ""}
            onChange={(v) => setLinkedTask(v)}
          />
          <div className="duration-inputs">
            <label>Focus <input type="number" min={1} max={180} value={focusInput} disabled={running} onChange={(e) => setFocusInput(e.target.value)} onBlur={commitDurations} onKeyDown={(e) => e.key === "Enter" && commitDurations()} /> min</label>
            <label>Break <input type="number" min={1} max={60} value={breakInput} disabled={running} onChange={(e) => setBreakInput(e.target.value)} onBlur={commitDurations} onKeyDown={(e) => e.key === "Enter" && commitDurations()} /> min</label>
          </div>
          <div className="presets">{PRESETS.map((n) => <button className={timer.focusMin === n ? "active" : ""} disabled={running} onClick={() => setDurations(n, timer.breakMin)} key={n}>{n} min</button>)}</div>
          <div className="timer-actions">
            <Button variant="secondary" icon="refresh" onClick={resetTimer}>Reset</Button>
            <Button icon={running ? "pause" : "play"} onClick={running ? pauseTimer : () => { unlockAudio(); alarm.dismissPausedNote(); startTimer(); }}>{running ? "Pause" : timer.status === "paused" ? "Resume" : timer.mode === "focus" ? "Start focus" : "Start break"}</Button>
          </div>
          {timer.mode === "focus" && timer.status !== "idle" && <button className="text-button break-now" onClick={startBreakNow}>Take a break now — focus time is paused until you’re back <Icon name="arrow" size={14} /></button>}
          {alarm.pausedNote && timer.status !== "running" && (
            <div className="paused-note"><Icon name="pause" size={14} /><span>Paused while you were away. Press Resume when you’re ready.</span><button onClick={alarm.dismissPausedNote} aria-label="Dismiss">×</button></div>
          )}
          <p className="auto-note">
            {timer.mode === "focus"
              ? `Next break: ${timer.breakMin} minutes · starts automatically with a chime`
              : timer.pausedFocusMs ? `Focus is paused with ${fmt(timer.pausedFocusMs)} left — it resumes after this break` : "Your focus timer is paused during breaks"}
            {linked && timer.mode === "focus" ? ` · completing adds ${timer.focusMin} min to “${linked.title}”` : ""}
          </p>
        </Card>

        <Card className="focus-guard">
          <div className="card-heading">
            <div><Badge tone="purple">Optional</Badge><h3>Focus Guard</h3></div>
            <label className="switch" aria-label="Focus Guard"><input type="checkbox" checked={guardOn || guard === "consent"} onChange={(e) => toggleGuard(e.target.checked)} /><i /></label>
          </div>
          <p>Gentle on-device nudges help you stay present during a session.</p>

          {guard === "consent" ? (
            <div className="guard-consent">
              <strong>Before we turn on your camera</strong>
              <ul>
                <li>Video is analysed <b>only in this browser</b>, in memory. Nothing is recorded, saved or uploaded.</li>
                <li>It checks three things: whether you’re at your desk, whether your eyes have been closed for a while, and whether a phone is in frame.</li>
                <li>Reminders are suggestions, never penalties. The camera turns off during breaks, when you switch this off, or leave this page.</li>
                <li>The first time, the detection models (about 25 MB) download from public CDNs and are cached for next time.</li>
              </ul>
              <div className="action-row">
                <Button variant="ghost" onClick={() => toggleGuard(false)}>Not now</Button>
                <Button icon="camera" onClick={giveConsent}>I agree — turn on camera</Button>
              </div>
            </div>
          ) : (
            <div className={`camera-preview ${showVideo ? "on" : ""}`}>
              <video ref={videoRef} className={showVideo ? "guard-video" : "guard-video hidden"} muted playsInline aria-label="Live camera preview (not recorded)" />
              {showVideo && (guard === "camera" || guard === "models") && <div className="guard-loading"><span className="spinner" /><small>{guard === "camera" ? "Waiting for camera permission…" : "Loading on-device models…"}</small></div>}
              {showVideo && guard === "on" && <div className="guard-overlay">{guardBadge}<small className="live-dot">LIVE · not recorded</small></div>}
              {!showVideo && <><Icon name="camera" size={34} /><span>{guardOn && timer.mode === "break" ? "Camera paused during your break" : "Camera is off"}</span></>}
            </div>
          )}

          {guardMsg && <div className="form-error"><Icon name="warning" size={16} /><span>{guardMsg}</span></div>}
          {warnings.map((w) => <small key={w} className="setting-msg">{w}</small>)}
          <div className="privacy-note"><Icon name="check" /><span><strong>100% on-device.</strong> No video is recorded or uploaded.</span></div>
          <div className="guard-mode">
            <span>Reminder mode</span>
            <div className="segmented">
              <button className={guardMode === "normal" ? "active" : ""} onClick={() => setGuardMode("normal")}>Normal · 1–2 min</button>
              <button className={guardMode === "demo" ? "active" : ""} onClick={() => setGuardMode("demo")}>Demo · 3–5 s</button>
            </div>
          </div>
          <div className="guard-sound">
            <label className="switch" aria-label="Reminder sound"><input type="checkbox" checked={prefs.guardSound} onChange={(e) => { if (e.target.checked) unlockAudio(); updatePrefs({ guardSound: e.target.checked }); }} /><i /></label>
            <span><strong>Reminder sound</strong><small>A distinct tone for each reminder · {guardMode === "demo" ? "Demo" : "Normal"} mode volume</small></span>
            <label className="volume-slider">
              <Icon name="bell" size={14} />
              <input type="range" min={0} max={100} step={5} value={volume} disabled={!prefs.guardSound} aria-label={`Reminder volume (${guardMode} mode)`}
                onChange={(e) => updatePrefs({ [volumeKey]: Number(e.target.value) })}
                onPointerUp={() => { unlockAudio(); playReminderTone("phone", volume / 100); }} />
              <b>{volume}%</b>
            </label>
            <div className="tone-tests">
              {(["away", "eyes", "phone"] as AlertKind[]).map((k) => (
                <button key={k} disabled={!prefs.guardSound} onClick={() => { unlockAudio(); playReminderTone(k, volume / 100); }} title={`Test the ${k === "away" ? "away" : k === "eyes" ? "eyes closed" : "phone"} tone`}>
                  <Icon name="play" size={11} /> {k === "away" ? "Away" : k === "eyes" ? "Eyes" : "Phone"}
                </button>
              ))}
            </div>
          </div>
          <div className="reminder-examples">
            <span>Friendly reminders for:</span>
            <Badge tone="gray">Away from desk · {secs(th.away)}</Badge>
            <Badge tone="gray">Eyes closed · {secs(th.eyes)}</Badge>
            <Badge tone="gray">Phone in frame · {secs(th.phone)}</Badge>
          </div>
          {guardOn && !running && timer.mode === "focus" && guard === "on" && <small className="setting-msg">Reminders start when your focus timer is running.</small>}
        </Card>

        <Card className="focus-stats">
          <span className="kicker">Today’s progress</span>
          <h3>{stats.sessions} session{stats.sessions === 1 ? "" : "s"} completed</h3>
          <div><strong>{stats.minutes}</strong><span>focused minutes</span></div>
          <div><strong>{stats.breaks}</strong><span>healthy break{stats.breaks === 1 ? "" : "s"}</span></div>
          <p>{stats.best ? `Your best day this week had ${stats.best} focus session${stats.best === 1 ? "" : "s"}.` : "Complete a session to start your streak."}</p>
        </Card>
      </div>

      {alarm.active && (() => {
        const a = alarm.active;
        const text = ALARM_TEXT[a.kind];
        const capLeft = Math.max(0, Math.ceil((SAFETY_CAP_MS - (Date.now() - a.startedAt)) / 1000));
        const soundState = !prefs.guardSound || volume === 0 ? "Reminder sound is off" : a.silenced ? "Sound stopped" : `Sound repeats every ${guardMode === "demo" ? 3 : 5} s`;
        return (
          <div className="guard-alert-backdrop" role="alertdialog" aria-modal="true" aria-labelledby="guard-alert-title">
            <section className={`guard-alert kind-${a.kind}`}>
              <span className="guard-alert-icon"><Icon name={a.kind === "eyes" ? "heart" : a.kind === "phone" ? "message" : "user"} size={26} /></span>
              <h2 id="guard-alert-title">{text.title}</h2>
              <p>{text.body}</p>
              <div className="guard-alert-actions">
                <Button icon="check" onClick={() => alarm.respond(a.kind === "phone" ? "ontrack" : "back")}>{a.kind === "phone" ? "Still on track" : "I’m back"}</Button>
                <Button variant="secondary" icon="timer" onClick={() => alarm.respond("break")}>Take a break</Button>
                <Button variant="ghost" icon="pause" onClick={() => alarm.respond("pause")}>Pause timer</Button>
              </div>
              <small>{soundState} · the timer pauses automatically in {capLeft} s if there’s no answer</small>
            </section>
          </div>
        );
      })()}
      <div className="toast-stack" aria-live="polite">
        {alarm.welcome && <div className="toast welcome-toast"><span className="welcome-wave">👋</span><div><strong>Welcome back</strong><p>Picking up right where you left off.</p></div></div>}
      </div>
    </div>
  );
}
