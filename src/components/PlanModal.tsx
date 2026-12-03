import { useEffect, useMemo, useState } from "react";
import type { PlanBlock } from "../types";
import { getState, savePlan, toLocalInput, uid, useMyTasks, usePrefs } from "../services/store";
import { planWithFallback } from "../services/ai";
import { modelLabel } from "../services/geminiModels";
import { fmtHours, fmtRange, isFixed, isOpen, ms, unscheduledFor, validateBlocks, type PlanDraft } from "../services/scheduler";
import Badge from "./Badge";
import Button from "./Button";
import Icon from "./Icon";
import Modal from "./Modal";

const DURATIONS = [30, 45, 60, 75, 90, 120];

export default function PlanModal({ mode, missedCount = 0, onClose }: { mode: "generate" | "replan"; missedCount?: number; onClose: () => void }) {
  const tasks = useMyTasks();
  const prefs = usePrefs();
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [blocks, setBlocks] = useState<PlanBlock[]>([]);
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState(false);
  const usingGemini = Boolean(prefs.geminiKey);

  useEffect(() => {
    let alive = true;
    const s = getState();
    const mine = s.tasks.filter((t) => t.ownerId === s.sessionUserId);
    planWithFallback(mine, prefs).then((d) => {
      if (!alive) return;
      setDraft(d);
      setBlocks(d.blocks);
    });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- generate once per opening

  const openTasks = tasks.filter((t) => !isFixed(t) && isOpen(t));
  const issues = useMemo(() => validateBlocks(blocks, tasks, prefs), [blocks, tasks, prefs]);
  const errors = Object.values(issues).filter((i) => i.level === "error").length;
  const unscheduled = useMemo(() => (edited ? unscheduledFor(tasks, blocks, Date.now()) : draft?.unscheduled ?? []), [edited, tasks, blocks, draft]);

  const days = useMemo(() => {
    const groups = new Map<string, PlanBlock[]>();
    [...blocks].sort((a, b) => a.start.localeCompare(b.start)).forEach((b) => {
      const key = b.start.slice(0, 10);
      groups.set(key, [...(groups.get(key) ?? []), b]);
    });
    return [...groups.entries()];
  }, [blocks]);

  const change = (id: string, patch: Partial<PlanBlock>) => {
    setEdited(true);
    setBlocks((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };
  const setDuration = (b: PlanBlock, minutes: number) => change(b.id, { end: toLocalInput(new Date(ms(b.start) + minutes * 60_000)) });
  const setStart = (b: PlanBlock, start: string) => {
    if (!start) return;
    const length = ms(b.end) - ms(b.start);
    change(b.id, { start, end: toLocalInput(new Date(ms(start) + length)) });
  };
  const setTask = (b: PlanBlock, taskId: string) => change(b.id, { taskId, title: tasks.find((t) => t.id === taskId)?.title ?? b.title, reason: "Added manually" });
  const remove = (id: string) => { setEdited(true); setBlocks((bs) => bs.filter((b) => b.id !== id)); };
  const addSession = () => {
    if (!openTasks.length) return;
    const last = [...blocks].sort((a, b) => b.end.localeCompare(a.end))[0];
    const base = last ? ms(last.end) + prefs.breakMinutes * 60_000 : Math.ceil(Date.now() / 900_000) * 900_000;
    setEdited(true);
    setBlocks((bs) => [...bs, { id: uid(), taskId: openTasks[0].id, title: openTasks[0].title, start: toLocalInput(new Date(base)), end: toLocalInput(new Date(base + 3_600_000)), reason: "Added manually" }]);
  };

  const approve = () => {
    if (!draft || errors) return;
    savePlan(blocks, draft.source, edited ? `${draft.summary} (Edited by you.)` : draft.summary);
    onClose();
  };

  const title = mode === "replan" ? "Replan unfinished tasks" : "Your proposed weekly plan";
  const subtitle = mode === "replan"
    ? `${missedCount} missed session${missedCount === 1 ? "" : "s"} — here are new openings for the remaining work. Nothing changes until you approve.`
    : "Nothing changes until you approve it.";

  return (
    <Modal title={title} subtitle={subtitle} onClose={onClose}>
      {!draft ? (
        <div className="plan-loading">
          <span className="spinner" />
          <strong>{usingGemini ? "Asking Gemini for a plan…" : "Building your plan…"}</strong>
          <small>{usingGemini ? "Falls back to the offline planner if Gemini is unavailable." : "Using the offline constraint planner (no Gemini key)."}</small>
        </div>
      ) : (
        <>
          <div className="plan-meta">
            <Badge tone={draft.source === "gemini" ? "purple" : "gray"}><Icon name="sparkles" size={12} /> {draft.source === "gemini" ? modelLabel(draft.model) || "Gemini" : "Offline planner"}</Badge>
            <span>{fmtHours(blocks.reduce((s, b) => s + (ms(b.end) - ms(b.start)) / 3_600_000, 0))} across {days.length} day{days.length === 1 ? "" : "s"}</span>
          </div>
          {draft.note && <div className="notice amber-notice"><Icon name="warning" size={16} /><span>{draft.note}</span></div>}
          <p className="plan-summary">{draft.summary}</p>
          {unscheduled.length > 0 && (
            <div className="notice red-notice">
              <Icon name="warning" size={16} />
              <span><strong>Doesn’t fit:</strong> {unscheduled.map((u) => `${u.title} (${fmtHours(u.hours)} short)`).join(", ")}</span>
            </div>
          )}
          {blocks.length === 0 && !editing && <p className="empty-note">No sessions to schedule — your open tasks are either done or fixed commitments.</p>}
          {days.map(([day, dayBlocks]) => (
            <div key={day} className="plan-day">
              <h4>{new Date(`${day}T00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })} <span>{fmtHours(dayBlocks.reduce((s, b) => s + (ms(b.end) - ms(b.start)) / 3_600_000, 0))}</span></h4>
              <div className="proposed-plan">
                {dayBlocks.map((b) => {
                  const issue = issues[b.id];
                  const minutes = Math.round((ms(b.end) - ms(b.start)) / 60_000);
                  return editing ? (
                    <div key={b.id} className={`plan-edit-row ${issue ? `has-${issue.level}` : ""}`}>
                      <select value={b.taskId} onChange={(e) => setTask(b, e.target.value)} aria-label="Task">
                        {openTasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
                        {!openTasks.some((t) => t.id === b.taskId) && <option value={b.taskId}>{b.title}</option>}
                      </select>
                      <input type="datetime-local" value={b.start} onChange={(e) => setStart(b, e.target.value)} aria-label="Start" />
                      <select value={DURATIONS.includes(minutes) ? minutes : ""} onChange={(e) => setDuration(b, Number(e.target.value))} aria-label="Duration">
                        {!DURATIONS.includes(minutes) && <option value="">{minutes} min</option>}
                        {DURATIONS.map((d) => <option key={d} value={d}>{d} min</option>)}
                      </select>
                      <button className="icon-only" onClick={() => remove(b.id)} aria-label="Remove session"><Icon name="trash" size={16} /></button>
                      {issue && <small className={`row-issue ${issue.level}`}>{issue.message}</small>}
                    </div>
                  ) : (
                    <div key={b.id}>
                      <Badge tone={issue?.level === "error" ? "red" : "blue"}>{fmtRange(ms(b.start), ms(b.end))}</Badge>
                      <strong>{b.title}{b.reason && <small>{b.reason}</small>}</strong>
                      <span>{minutes} min</span>
                      {issue && <small className={`row-issue ${issue.level}`}>{issue.message}</small>}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {editing && <button className="text-button add-session" onClick={addSession} disabled={!openTasks.length}><Icon name="plus" size={15} /> Add session</button>}
          {errors > 0 && <div className="form-error"><Icon name="warning" size={16} /><span>Fix {errors} session{errors === 1 ? "" : "s"} marked in red before approving.</span></div>}
          <div className="modal-actions">
            <Button variant="ghost" onClick={onClose}>Discard</Button>
            <Button variant="secondary" icon={editing ? "check" : "pencil"} onClick={() => setEditing(!editing)}>{editing ? "Done editing" : "Edit plan"}</Button>
            <Button onClick={approve} icon="check" disabled={errors > 0 || blocks.length === 0}>Approve</Button>
          </div>
        </>
      )}
    </Modal>
  );
}
