import { useRef, useState } from "react";
import type { User } from "../types";
import { followUpSummary, saveWellnessCheck, useMyChecks, useMyFollowUps } from "../services/store";
import { checkNote, useBurnoutSignal } from "../services/wellness";
import Badge from "../components/Badge";
import BurnoutBanner from "../components/BurnoutBanner";
import Button from "../components/Button";
import Card from "../components/Card";
import Icon from "../components/Icon";
import SupportContacts from "../components/SupportContacts";
import { useSupportTools } from "../components/SupportTools";

const SCALES = [
  { key: "energy", label: "Energy", low: "Drained", high: "Energized" },
  { key: "stress", label: "Stress", low: "Calm", high: "Overwhelmed" },
  { key: "sleep", label: "Sleep quality", low: "Poor", high: "Restful" },
  { key: "workload", label: "Perceived workload", low: "Light", high: "Too much" },
] as const;
type ScaleKey = (typeof SCALES)[number]["key"];

const fmtDate = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const statusTone = { New: "blue", Contacted: "amber", Resolved: "green" } as const;

export default function Wellness({ user }: { user: User }) {
  const checks = useMyChecks();
  const followUps = useMyFollowUps();
  const signal = useBurnoutSignal();
  const consentRef = useRef<HTMLElement>(null);
  const [values, setValues] = useState<Record<ScaleKey, number>>({ energy: 6, stress: 5, sleep: 6, workload: 6 });
  const [reflection, setReflection] = useState("");
  const [shared, setShared] = useState(false);
  const [followUp, setFollowUp] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const { run, modals } = useSupportTools(() => consentRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }));

  const last = checks[0];
  const program = user.role === "Professor" ? user.department || "Faculty" : [user.program, user.section].filter(Boolean).join(" · ") || "Student";

  const toggleShared = (on: boolean) => {
    setShared(on);
    if (!on) setFollowUp(false); // follow-up is impossible without consent
  };

  const save = () => {
    const r = saveWellnessCheck({ ...values, reflection, shared, followUp });
    if (!r.ok) return setSaved(r.error);
    setSaved(r.request ? "Saved. Your follow-up request was sent to QCU Guidance — they’ll reach out." : shared ? "Saved. Guidance only receives your summary when you also request a follow-up." : "Saved privately on this device.");
    setReflection("");
    setShared(false);
    setFollowUp(false);
  };

  return (
    <div className="page-stack">
      <div className="welcome-row"><div><h2>How are you, really?</h2><p>A private, non-diagnostic check-in to help Planova pace your week.</p></div><Badge tone="green"><Icon name="heart" size={14} /> Private by default</Badge></div>
      <BurnoutBanner signal={signal} run={run} />
      <div className="wellness-grid">
        <div className="wellness-main">
          <Card className="checkin-card">
            <div className="card-heading"><div><span className="kicker">Takes about 2 minutes</span><h3>Wellness check</h3></div><span className="step-count">{checks.length ? `${checks.length} saved` : "First check-in"}</span></div>
            {SCALES.map((s) => (
              <label className="range-field" key={s.key}>
                <span><strong>{s.label}</strong><b>{values[s.key]}/10</b></span>
                <input type="range" min="1" max="10" value={values[s.key]} onChange={(e) => { setSaved(null); setValues((v) => ({ ...v, [s.key]: Number(e.target.value) })); }} />
                <small><span>{s.low}</span><span>{s.high}</span></small>
              </label>
            ))}
            <label className="field">
              <span>Anything on your mind? <em className="char-count">{reflection.length}/500</em></span>
              <textarea placeholder="A short reflection — only share what feels comfortable." rows={4} maxLength={500} value={reflection} onChange={(e) => { setSaved(null); setReflection(e.target.value); }} />
            </label>
            <Button className="full" icon="check" onClick={save}>Save my check-in</Button>
            {saved && <div className="inline-notice post-ok"><Icon name="check" size={16} /><span>{saved}</span></div>}
            <p className="non-diagnostic">This check is for reflection and planning support only. It is not a diagnosis, and Planova never calculates risk scores.</p>
          </Card>

          {last && (
            <Card className="last-check">
              <div className="card-heading">
                <div><span className="kicker">Your last check-in</span><h3>{fmtDate(last.createdAt)}</h3></div>
                <Badge tone={last.followUp ? "purple" : last.shared ? "blue" : "gray"}>{last.followUp ? "Follow-up requested" : last.shared ? "Consented" : "Private"}</Badge>
              </div>
              <div className="check-bars">
                {SCALES.map((s) => (
                  <div key={s.key}><span>{s.label}</span><div className="mini-progress"><i style={{ width: `${last[s.key] * 10}%` }} /></div><b>{last[s.key]}</b></div>
                ))}
              </div>
              {last.reflection && <blockquote>“{last.reflection}”</blockquote>}
              <p className="check-note">{checkNote(last)}</p>
              {checks.length > 1 && <button className="text-button" onClick={() => setShowHistory(!showHistory)}>{showHistory ? "Hide history" : `Show history (${checks.length})`} <Icon name="arrow" size={15} /></button>}
              {showHistory && (
                <div className="check-history">
                  {checks.map((c) => (
                    <div key={c.id}><span>{fmtDate(c.createdAt)}</span><small>Energy {c.energy} · Stress {c.stress} · Sleep {c.sleep} · Workload {c.workload}</small>{c.followUp && <Badge tone="purple">Follow-up</Badge>}</div>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>

        <div className="wellness-side">
          <Card className="support-options">
            <span className="kicker">Burnout support</span><h3>Choose what feels helpful</h3>
            <button onClick={() => run("quick")}><span className="option-icon purple"><Icon name="heart" /></span><span><strong>Quick 1-min check</strong><small>Pause and name what you need</small></span><Icon name="arrow" /></button>
            <button onClick={() => run("break")}><span className="option-icon amber"><Icon name="timer" /></span><span><strong>Recovery Break Timer</strong><small>A guided 2 or 5-minute reset</small></span><Icon name="arrow" /></button>
            <button onClick={() => run("adjust")}><span className="option-icon blue"><Icon name="sparkles" /></span><span><strong>Adjust my schedule</strong><small>Preview a lighter plan first</small></span><Icon name="arrow" /></button>
          </Card>

          <Card className="consent-card">
            <span className="kicker" ref={consentRef}>You stay in control</span><h3>Guidance support</h3>
            <label>
              <input type="checkbox" checked={shared} onChange={(e) => toggleShared(e.target.checked)} />
              <span>Share my reflection summary with QCU Guidance <small>Only your name, role, program, date and reflection. Never your scores, schedule or tasks.</small></span>
            </label>
            <label className={!shared ? "disabled" : ""}>
              <input type="checkbox" disabled={!shared} checked={followUp} onChange={(e) => setFollowUp(e.target.checked)} />
              <span>I would like someone from QCU Guidance to follow up with me.</span>
            </label>
            {shared && followUp && (
              <div className="share-preview">
                <span className="quick-label">Guidance will see</span>
                <p><strong>{user.name}</strong> · {user.role} · {program}</p>
                <p>“{followUpSummary(reflection)}”</p>
                <small>Sent when you press Save my check-in.</small>
              </div>
            )}
            {followUps.length > 0 && (
              <div className="my-followups">
                <span className="quick-label">Your follow-up requests</span>
                {followUps.slice(0, 3).map((r) => <div key={r.id}><span>{new Date(r.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span><Badge tone={statusTone[r.status]}>{r.status}</Badge></div>)}
              </div>
            )}
          </Card>

          <SupportContacts />
        </div>
      </div>
      {modals}
    </div>
  );
}
