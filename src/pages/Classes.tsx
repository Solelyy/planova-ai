import { useMemo, useState } from "react";
import { deadlineExternalId, deadlineTaskInput, joinSection, leaveSection, useMyClasses, useMyTasks, type TaskInput } from "../services/store";
import { dueLabel, formatTime } from "../utils/dates";
import Badge from "../components/Badge";
import Button from "../components/Button";
import Card from "../components/Card";
import Field from "../components/Field";
import FormError from "../components/FormError";
import Icon from "../components/Icon";
import TaskModal from "../components/TaskModal";
import { CLOUD } from "../services/firebaseConfig";
import { cloudJoin } from "../services/cloud";

export const JOIN_CODE_KEY = "planova.pendingJoinCode";

function takePendingCode() {
  try {
    const code = sessionStorage.getItem(JOIN_CODE_KEY);
    sessionStorage.removeItem(JOIN_CODE_KEY);
    return code ?? "";
  } catch {
    return "";
  }
}

const statusBadge = {
  accepted: { tone: "green" as const, label: "Accepted" },
  pending: { tone: "amber" as const, label: "Pending" },
  declined: { tone: "red" as const, label: "Declined" },
};

export default function Classes() {
  const classes = useMyClasses();
  const tasks = useMyTasks();
  const [fromLink] = useState(takePendingCode);
  const [code, setCode] = useState(fromLink);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [adding, setAdding] = useState<Partial<TaskInput> | null>(null);
  const inPlan = useMemo(() => new Map(tasks.filter((t) => t.externalId).map((t) => [t.externalId, t])), [tasks]);

  const [joining, setJoining] = useState(false);
  const join = async () => {
    setSuccess(null);
    setJoining(true);
    const r = CLOUD ? await cloudJoin(code) : joinSection(code);
    setJoining(false);
    if (!r.ok) return setError(r.error);
    setError(null);
    setCode("");
    setSuccess(`Request sent to ${r.section.name} · ${r.section.subject}. It stays pending until your professor accepts.`);
  };

  return (
    <div className="page-stack">
      <div className="welcome-row"><div><h2>My classes</h2><p>Join sections and bring posted deadlines into your personal plan.</p></div></div>
      <div className="classes-grid">
        <Card className="join-card">
          <div className="option-icon blue"><Icon name="plus" /></div>
          <h3>Join a class</h3>
          <p>Paste the invite link or enter the 6-character class code from your professor.</p>
          {fromLink && !success && <div className="notice"><Icon name="link" size={16} /><span>You opened an invite link. Review the code and request to join.</span></div>}
          <form onSubmit={(e) => { e.preventDefault(); join(); }}>
            <Field placeholder="Invite link or code (e.g. QCU3A7)" value={code} onChange={(v) => { setCode(v); setError(null); }} />
            <FormError message={error} />
            <Button type="submit" className="full" disabled={!code.trim() || joining}>{joining ? "Sending…" : "Request to join"}</Button>
          </form>
          {success && <div className="inline-notice post-ok"><Icon name="check" size={16} /><span>{success}</span></div>}
          <div className="notice"><Icon name="timer" /><span>Requests stay pending until your professor approves them. Professors see only your name, program and section — never your schedule.</span></div>
        </Card>

        <div className="class-list">
          {classes.length === 0 && (
            <Card className="empty-card">
              <div className="option-icon purple"><Icon name="book" /></div>
              <h3>No classes yet</h3>
              <p>Once you join a section, its posted deadlines show up here.</p>
            </Card>
          )}
          {classes.map(({ membership, section, professorName, deadlines }, i) => {
            const badge = statusBadge[membership.status];
            return (
              <Card key={membership.id} className="class-card">
                <div className={`class-color c${i % 2}`}><Icon name="book" /></div>
                <div className="class-info">
                  <Badge tone={badge.tone}>{badge.label}</Badge>
                  <h3>{section.subject}</h3>
                  <p>{section.name} · {professorName}</p>
                </div>
                {membership.status === "pending" && <Button variant="ghost" onClick={() => leaveSection(membership.id)}>Cancel request</Button>}
                {membership.status === "declined" && <Button variant="ghost" onClick={() => leaveSection(membership.id)}>Dismiss</Button>}
                {membership.status === "accepted" && <span className="class-count">{deadlines.length} deadline{deadlines.length === 1 ? "" : "s"}</span>}
                {membership.status === "accepted" && (
                  <div className="class-deadlines">
                    {deadlines.length === 0 && <p className="empty-note">No deadlines posted yet.</p>}
                    {deadlines.map((d) => {
                      const task = inPlan.get(deadlineExternalId(d.id));
                      const due = dueLabel(d.due);
                      const past = new Date(d.due).getTime() < Date.now();
                      return (
                        <div className="posted-deadline" key={d.id}>
                          <span>
                            <strong>{d.kind && <Badge tone="purple">{d.kind[0].toUpperCase() + d.kind.slice(1)}</Badge>}{d.title} <Badge tone={due.tone}>{due.label}</Badge></strong>
                            <small>{new Date(d.due).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} · {formatTime(d.due)}{d.endsAt ? `–${formatTime(d.endsAt)}` : ""}{d.notes ? ` · ${d.notes}` : ""}</small>
                          </span>
                          {task
                            ? <Badge tone="green"><Icon name="check" size={11} /> In your plan</Badge>
                            : <Button variant="secondary" icon="plus" disabled={past} onClick={() => setAdding(deadlineTaskInput(d.id))}>{past ? "Past due" : "Add to my plan"}</Button>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </div>
      {adding && <TaskModal initial={adding} defaultType="Class deadline" onClose={() => setAdding(null)} />}
    </div>
  );
}
