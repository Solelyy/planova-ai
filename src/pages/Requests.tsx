import { useState } from "react";
import type { FollowUpStatus } from "../types";
import { initials, setFollowUpStatus, useFollowUpQueue } from "../services/store";
import Card from "../components/Card";
import Icon from "../components/Icon";

const STATUSES: FollowUpStatus[] = ["New", "Contacted", "Resolved"];
const WEEK = 7 * 86_400_000;

/**
 * Guidance queue: only people who consented to share AND asked for a follow-up.
 * Shows name, role, program, date, reflection summary and status — no scores.
 */
export default function Requests() {
  const queue = useFollowUpQueue();
  const [filter, setFilter] = useState<FollowUpStatus | "All">("All");
  const rows = filter === "All" ? queue : queue.filter((r) => r.status === filter);
  const count = (s: FollowUpStatus) => queue.filter((r) => r.status === s).length;
  const resolvedThisWeek = queue.filter((r) => r.status === "Resolved" && Date.now() - new Date(r.updatedAt).getTime() < WEEK).length;

  return (
    <div className="page-stack">
      <div className="welcome-row">
        <div><h2>Follow-up requests</h2><p>Only people who explicitly shared a reflection and requested contact appear here.</p></div>
        <div className="privacy-pill"><Icon name="check" /><span>No schedules, tasks, or risk scores</span></div>
      </div>
      <div className="guidance-stats">
        <Card><span className="option-icon red"><Icon name="bell" /></span><div><strong>{count("New")}</strong><span>New request{count("New") === 1 ? "" : "s"}</span></div></Card>
        <Card><span className="option-icon amber"><Icon name="message" /></span><div><strong>{count("Contacted")}</strong><span>Being contacted</span></div></Card>
        <Card><span className="option-icon green"><Icon name="check" /></span><div><strong>{resolvedThisWeek}</strong><span>Resolved this week</span></div></Card>
      </div>
      <div className="segmented request-filter">
        {(["All", ...STATUSES] as const).map((f) => (
          <button key={f} className={filter === f ? "active" : ""} onClick={() => setFilter(f)}>{f}{f !== "All" ? ` (${count(f)})` : ""}</button>
        ))}
      </div>
      <Card className="requests-table">
        <div className="table-head"><span>Person</span><span>Role & program</span><span>Submitted</span><span>Reflection summary</span><span>Status</span></div>
        {rows.length === 0 && <p className="empty-note">{queue.length ? `No ${filter.toLowerCase()} requests.` : "No follow-up requests yet. They appear when someone consents and asks to be contacted."}</p>}
        {rows.map((r) => (
          <div className="table-row" key={r.id}>
            <span className="person-cell"><i>{initials(r.name)}</i><strong>{r.name}</strong></span>
            <span><strong>{r.role}</strong><small>{r.program}</small></span>
            <span>{new Date(r.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}<small>{new Date(r.createdAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</small></span>
            <span>{r.summary}</span>
            <span>
              <select value={r.status} onChange={(e) => setFollowUpStatus(r.id, e.target.value as FollowUpStatus)} className={`status-select ${r.status.toLowerCase()}`} aria-label={`Status for ${r.name}`}>
                {STATUSES.map((s) => <option key={s}>{s}</option>)}
              </select>
            </span>
          </div>
        ))}
      </Card>
    </div>
  );
}
