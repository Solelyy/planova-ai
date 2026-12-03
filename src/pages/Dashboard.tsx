import { useMemo, useState } from "react";
import type { Page, Task, User } from "../types";
import { ROSTER_FILTER_KEY, toLocalInput, toggleBlockDone, toggleTaskDone, useMyTasks, usePlan, usePrefs, type TaskInput } from "../services/store";
import { syncClassroom } from "../services/classroom";
import { computeWorkload, detectConflicts, fmtHours, generateRulePlan, isFixed, isOpen, missedBlocks, todayTimeline, type Conflict } from "../services/scheduler";
import { dueLabel, formatTime, greeting, shortClock, weekRangeLabel } from "../utils/dates";
import useNow from "../utils/useNow";
import Badge, { type Tone } from "../components/Badge";
import Button from "../components/Button";
import Card from "../components/Card";
import BurnoutBanner from "../components/BurnoutBanner";
import FitCheck from "../components/FitCheck";
import StudentsCard, { type RosterFilter } from "../components/StudentsCard";
import { useSupportTools } from "../components/SupportTools";
import { useBurnoutSignal } from "../services/wellness";
import Icon from "../components/Icon";
import Modal from "../components/Modal";
import PlanModal from "../components/PlanModal";
import TaskModal from "../components/TaskModal";

const TASKS_PREVIEW = 5;

const conflictBadge: Record<Conflict["kind"], { label: string; tone: Tone }> = {
  overdue: { label: "Overdue", tone: "red" },
  deadline: { label: "Deadline risk", tone: "red" },
  overlap: { label: "Schedule conflict", tone: "amber" },
  day: { label: "Overloaded day", tone: "amber" },
};

const ringColor = { green: "var(--green)", amber: "var(--blue)", red: "var(--red)" };

export default function Dashboard({ user, setPage }: { user: User; setPage: (p: Page) => void }) {
  const tasks = useMyTasks();
  const prefs = usePrefs();
  const plan = usePlan();
  const now = useNow();
  const [taskModal, setTaskModal] = useState<{ task: Task | null; initial?: Partial<TaskInput> } | null>(null);
  const [planModal, setPlanModal] = useState<"generate" | "replan" | null>(null);
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const professor = user.role === "Professor";
  const signal = useBurnoutSignal();
  const support = useSupportTools(() => setPage("Wellness"));

  const workload = useMemo(() => computeWorkload(tasks, prefs, now), [tasks, prefs, now]);
  const conflicts = useMemo(() => detectConflicts(tasks, prefs, now, plan?.blocks.filter((b) => b.end > toLocalInput(new Date(now))) ?? []), [tasks, prefs, now, plan]);
  const missed = useMemo(() => (plan ? missedBlocks(plan.blocks, tasks, now) : []), [plan, tasks, now]);
  const suggestion = useMemo(() => (plan ? null : generateRulePlan(tasks, prefs, now)), [plan, tasks, prefs, now]);
  const timeline = useMemo(() => todayTimeline(plan ? plan.blocks : suggestion?.blocks ?? [], tasks, now), [plan, suggestion, tasks, now]);
  const sessions = timeline.filter((i) => i.kind === "session");

  const flexible = tasks.filter((t) => !isFixed(t));
  const open = flexible.filter(isOpen);
  const removed = flexible.filter((t) => t.sourceStatus === "removed");
  const ordered = [...open, ...tasks.filter((t) => isFixed(t) && new Date(t.deadline).getTime() + t.estHours * 3_600_000 > now), ...removed, ...flexible.filter((t) => t.progress >= 100 && t.sourceStatus !== "removed")];
  const visible = showAll ? ordered : ordered.slice(0, TASKS_PREVIEW);
  const upcoming = open.slice(0, 3);
  const doneCount = flexible.length - open.length;
  const topConflict = conflicts[0];
  const loadPct = Math.round(workload.loadPct);

  // Hand a roster filter to My Sections (read once there), then navigate.
  const openRoster = (filter: RosterFilter) => {
    try {
      sessionStorage.setItem(ROSTER_FILTER_KEY, JSON.stringify(filter));
    } catch {
      // storage blocked — My Sections just opens unfiltered
    }
    setPage("My Sections");
  };

  const importClassroom = async () => {
    if (prefs.classroomStatus !== "connected") {
      setPage("Settings");
      return;
    }
    setImporting(true);
    try {
      const added = await syncClassroom();
      setNotice(added ? `Imported ${added} deadline${added > 1 ? "s" : ""} from Google Classroom.` : "Already up to date — no new Classroom deadlines.");
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="page-stack">
      <div className="welcome-row">
        <div>
          <h2>{greeting()}, {user.name.replace(/^Prof\.\s*/i, "").split(" ")[0]}!</h2>
          <p>Here’s your workload outlook for {weekRangeLabel()}.</p>
        </div>
        <div className="action-row">
          <Button variant="secondary" icon="refresh" onClick={importClassroom} disabled={importing}>{importing ? "Importing…" : "Import Classroom"}</Button>
          <Button icon="sparkles" onClick={() => setPlanModal("generate")}>Generate weekly plan</Button>
        </div>
      </div>
      {notice && <div className="inline-notice"><Icon name="check" size={16} /><span>{notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss">×</button></div>}
      <div className="dashboard-grid">
        <Card className="workload-card">
          <div className="card-heading"><div><span className="kicker">Next 7 days</span><h3>Your workload</h3></div><Badge tone={workload.tone}>{workload.status}</Badge></div>
          <div className="workload-main">
            <div className="ring" style={{ background: `conic-gradient(${ringColor[workload.tone]} 0 ${Math.min(100, loadPct)}%, #e9eef8 ${Math.min(100, loadPct)}%)` }}>
              <div><strong>{fmtHours(workload.committedHours)}</strong><span>of {fmtHours(workload.capacityHours)}</span></div>
            </div>
            <div className="metric-list">
              <div><span><i className="dot blue" />Estimated tasks</span><strong>{fmtHours(workload.taskHours)}</strong></div>
              <div><span><i className="dot purple" />Classes & busy</span><strong>{fmtHours(workload.busyHours)}</strong></div>
              <div><span><i className="dot green" />Available</span><strong className={workload.availableHours < 0 ? "text-over" : ""}>{workload.availableHours < 0 ? `${fmtHours(-workload.availableHours)} over` : fmtHours(workload.availableHours)}</strong></div>
            </div>
          </div>
          <div className="progress-label"><span>Load vs. your available hours (breaks included)</span><strong>{workload.capacityHours > 0 ? `${loadPct}%` : "No hours set"}</strong></div>
          <div className={`progress ${workload.tone === "red" ? "over" : ""}`}><i style={{ width: `${Math.min(100, loadPct)}%` }} /></div>
        </Card>

        {topConflict ? (
          <Card className="warning-card">
            <div className="warning-icon"><Icon name="warning" /></div>
            <div>
              <Badge tone={conflictBadge[topConflict.kind].tone}>{conflictBadge[topConflict.kind].label}</Badge>
              <h3>{topConflict.title}</h3>
              <p>{topConflict.detail}</p>
              <button onClick={() => setConflictsOpen(true)}>{conflicts.length > 1 ? `Review all ${conflicts.length}` : "Review"} <Icon name="arrow" size={15} /></button>
            </div>
          </Card>
        ) : (
          <Card className="warning-card ok">
            <div className="warning-icon"><Icon name="check" /></div>
            <div>
              <Badge tone="green">On track</Badge>
              <h3>No conflicts ahead</h3>
              <p>Every deadline fits in your free time, with breaks included.</p>
            </div>
          </Card>
        )}

        <Card className="deadlines-card">
          <div className="card-heading"><div><span className="kicker">Coming up</span><h3>Upcoming deadlines</h3></div><button className="text-button" onClick={() => setShowAll(true)}>View all</button></div>
          <div className="deadline-list">
            {upcoming.length === 0 && <p className="empty-note">No open deadlines. Enjoy the breathing room.</p>}
            {upcoming.map((t) => {
              const d = new Date(t.deadline);
              const due = dueLabel(t.deadline);
              return (
                <div key={t.id}>
                  <time><strong>{d.getDate()}</strong><span>{d.toLocaleDateString(undefined, { month: "short" }).toUpperCase()}</span></time>
                  <p><strong>{t.title}</strong><span>{t.type} · {formatTime(t.deadline)}</span></p>
                  <Badge tone={due.tone}>{due.label}</Badge>
                </div>
              );
            })}
          </div>
        </Card>

        <Card className="today-card">
          <div className="card-heading">
            <div><span className="kicker">{new Date(now).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</span><h3>Today’s plan</h3></div>
            {plan ? <Badge tone="green">{sessions.filter((s) => s.done).length} of {sessions.length}</Badge> : <Badge tone="gray">Suggested</Badge>}
          </div>
          {missed.length > 0 && (
            <button className="missed-row" onClick={() => setPlanModal("replan")}>
              <Icon name="refresh" size={15} /><span>{missed.length} missed session{missed.length === 1 ? "" : "s"}</span><strong>Replan</strong>
            </button>
          )}
          <div className="timeline">
            {timeline.length === 0 && <p className="empty-note">{plan ? "Nothing scheduled today. Use the time to rest or get ahead." : "No sessions needed today."}</p>}
            {timeline.map((item) => {
              const current = item.start <= now && now < item.end;
              const cls = item.done ? "done" : current ? "current" : "";
              const toggle = plan && item.kind === "session" && item.blockId ? () => toggleBlockDone(item.blockId) : undefined;
              return (
                <div key={item.key} className={`${cls} ${item.kind} ${toggle ? "clickable" : ""}`} onClick={toggle} title={toggle ? (item.done ? "Mark as not done" : "Mark session done") : undefined}>
                  <span>{shortClock(item.start)}</span><i />
                  <p><strong>{item.title}</strong><small>{item.done && item.kind === "session" ? "Completed" : item.detail}</small></p>
                </div>
              );
            })}
          </div>
          {!plan && sessions.length > 0 && <button className="text-button" onClick={() => setPlanModal("generate")}>Review & approve plan <Icon name="arrow" size={15} /></button>}
        </Card>

        {professor && <StudentsCard onOpen={openRoster} />}

        <Card className="tasks-card">
          <div className="card-heading">
            <div><span className="kicker">Stay on track · {doneCount} of {flexible.length} done</span><h3>Tasks & commitments</h3></div>
            <Button variant="secondary" icon="plus" onClick={() => setTaskModal({ task: null })}>Add task</Button>
          </div>
          <div className="task-table">
            {tasks.length === 0 && <p className="empty-note">No tasks yet. Add your first task or commitment to start planning.</p>}
            {visible.map((task) => {
              const fixed = isFixed(task);
              const gone = task.sourceStatus === "removed";
              const done = !fixed && !gone && task.progress >= 100;
              const due = dueLabel(task.deadline, done);
              return (
                <div key={task.id} className={`task-row ${done ? "is-done" : ""} ${gone ? "is-removed" : ""}`} onClick={() => setTaskModal({ task })}>
                  {fixed
                    ? <span className="task-check fixed" title="Fixed commitment"><Icon name="calendar" size={12} /></span>
                    : <button className={`task-check ${done ? "checked" : ""}`} aria-label={done ? "Mark as not done" : "Mark as done"} onClick={(e) => { e.stopPropagation(); toggleTaskDone(task.id); }}><Icon name="check" size={14} /></button>}
                  <div><strong>{task.title}</strong><span>{fixed ? `${task.type} · ${formatTime(task.deadline)} · ${task.estHours}h` : `${task.type} · ${task.priority} priority · ${task.estHours}h`}</span></div>
                  <Badge tone={gone ? "gray" : fixed ? "purple" : due.tone}>{gone ? "Removed by professor" : fixed ? dueLabel(task.deadline).label : due.label}</Badge>
                  {fixed ? <span /> : <div className="mini-progress"><i style={{ width: `${task.progress}%` }} /></div>}
                  <b>{fixed ? "" : `${task.progress}%`}</b>
                </div>
              );
            })}
          </div>
          {ordered.length > TASKS_PREVIEW && (
            <button className="text-button show-more" onClick={() => setShowAll(!showAll)}>{showAll ? "Show less" : `Show all ${ordered.length} tasks`} <Icon name="arrow" size={15} /></button>
          )}
        </Card>

        <FitCheck onAddTask={(initial) => setTaskModal({ task: null, initial })} />

        <BurnoutBanner signal={signal} run={support.run} />
      </div>

      {support.modals}
      {taskModal && <TaskModal task={taskModal.task} initial={taskModal.initial} defaultType={professor ? "Class prep" : "Assignment"} onClose={() => setTaskModal(null)} />}
      {planModal && <PlanModal mode={planModal} missedCount={missed.length} onClose={() => setPlanModal(null)} />}
      {conflictsOpen && (
        <Modal title="Workload conflicts" subtitle="Based on your tasks, commitments and available hours." onClose={() => setConflictsOpen(false)}>
          <div className="conflict-list">
            {conflicts.map((c) => (
              <div key={c.id}>
                <Badge tone={conflictBadge[c.kind].tone}>{conflictBadge[c.kind].label}</Badge>
                <strong>{c.title}</strong>
                <p>{c.detail}</p>
              </div>
            ))}
          </div>
          <div className="modal-actions">
            <Button variant="ghost" onClick={() => setConflictsOpen(false)}>Close</Button>
            <Button variant="secondary" onClick={() => { setConflictsOpen(false); setPage("Settings"); }}>Adjust availability</Button>
            <Button icon="sparkles" onClick={() => { setConflictsOpen(false); setPlanModal("generate"); }}>Generate a plan</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
