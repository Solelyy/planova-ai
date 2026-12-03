import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import type { DateSelectArg, EventClickArg, EventDropArg } from "@fullcalendar/core";
import type { Page, Role, Task } from "../types";
import {
  deadlineExternalId, deadlineTaskInput, toggleBlockDone, toggleTaskDone, toLocalInput, useMyClasses, useMySections, useMyTasks,
  usePlan, usePrefs, type TaskInput,
} from "../services/store";
import { applyProposal, simulate, snapshot, type Proposal } from "../services/assistant";
import { buildEvents, CATEGORIES, type Category, type ClassDeadlineItem, type EventMeta } from "../services/calendarEvents";
import { fmtDay, fmtHours, fmtRange, isFixed, missedBlocks, ms, remainingHours } from "../services/scheduler";
import { dueLabel, formatTime } from "../utils/dates";
import useNow from "../utils/useNow";
import Badge from "../components/Badge";
import Button from "../components/Button";
import Card from "../components/Card";
import Icon from "../components/Icon";
import Modal from "../components/Modal";
import ProposalCard from "../components/ProposalCard";
import TaskModal from "../components/TaskModal";

type ViewName = "timeGridWeek" | "dayGridMonth" | "timeGridDay" | "listWeek";
const VIEWS: { name: ViewName; label: string }[] = [
  { name: "timeGridWeek", label: "Week" },
  { name: "dayGridMonth", label: "Month" },
  { name: "timeGridDay", label: "Day" },
  { name: "listWeek", label: "Agenda" },
];
const LEGEND: Category[] = ["academic", "personal", "busy", "done", "overload", "deadline"];
const MOBILE = "(max-width: 760px)";
const WEEK = 7 * 86_400_000;

/** Posted section deadlines: everything a professor posted, or a student's accepted classes. */
function ClassDeadlines({ role }: { role: Role }) {
  const sections = useMySections();
  const classes = useMyClasses();
  const tasks = useMyTasks();
  const items = useMemo(() => {
    const list = role === "Professor"
      ? sections.flatMap((s) => s.deadlines.map((d) => ({ d, where: `${s.name} · ${s.subject}`, meta: `${s.accepted.length} student${s.accepted.length === 1 ? "" : "s"}` })))
      : classes.filter((c) => c.membership.status === "accepted").flatMap((c) => c.deadlines.map((d) => ({ d, where: `${c.section.name} · ${c.section.subject}`, meta: tasks.some((t) => t.externalId === deadlineExternalId(d.id)) ? "In your plan" : "Not in plan yet" })));
    return list.filter((x) => new Date(x.d.due).getTime() > Date.now() - 86_400_000).sort((a, b) => a.d.due.localeCompare(b.d.due));
  }, [role, sections, classes, tasks]);
  return (
    <Card className="class-deadlines-card">
      <div className="card-heading"><div><span className="kicker">{role === "Professor" ? "Posted to your sections" : "From your classes"}</span><h3>Class deadlines</h3></div><Badge tone="amber">{items.length}</Badge></div>
      {items.length === 0 && <p className="empty-note">{role === "Professor" ? "Nothing posted yet — use Post a deadline in My Sections." : "No upcoming deadlines from your classes."}</p>}
      <div className="deadline-list">
        {items.map(({ d, where, meta }) => {
          const date = new Date(d.due);
          const due = dueLabel(d.due);
          return (
            <div key={d.id}>
              <time><strong>{date.getDate()}</strong><span>{date.toLocaleDateString(undefined, { month: "short" }).toUpperCase()}</span></time>
              <p><strong>{d.title}</strong><span>{where} · {formatTime(d.due)} · {meta}</span></p>
              <Badge tone={due.tone}>{due.label}</Badge>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

/** Simulated change → Apply / Cancel. Writes only through applyProposal. */
function PreviewModal({ title, subtitle, initial, onClose, children }: { title: string; subtitle: string; initial: Proposal; onClose: () => void; children?: (p: Proposal) => ReactNode }) {
  const [proposal, setProposal] = useState(initial);
  const [stale, setStale] = useState(false);
  const apply = () => {
    const r = applyProposal(proposal);
    if ("updated" in r) {
      setProposal(r.updated);
      setStale(true);
    } else onClose();
  };
  return (
    <Modal title={title} subtitle={subtitle} onClose={onClose}>
      <ProposalCard proposal={proposal} stale={stale} onApply={apply} onCancel={onClose} />
      {children?.(proposal)}
    </Modal>
  );
}

const toneFor = (c: Category) => (c === "done" ? "green" : c === "deadline" ? "amber" : c === "personal" ? "purple" : c === "busy" ? "gray" : c === "overload" ? "red" : "blue");
const kindLabel = { session: "Focus session", deadline: "Deadline", commitment: "Fixed commitment", classDeadline: "Posted class deadline", overload: "Overload" };

export default function CalendarPage({ role, setPage }: { role: Role; setPage: (p: Page) => void }) {
  const tasks = useMyTasks();
  const plan = usePlan();
  const prefs = usePrefs();
  const sections = useMySections();
  const classes = useMyClasses();
  const now = useNow();
  const calRef = useRef<FullCalendar>(null);
  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE).matches);
  const [view, setView] = useState<ViewName>(() => (window.matchMedia(MOBILE).matches ? "listWeek" : "timeGridWeek"));
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<{ meta: EventMeta; title: string; start: Date; end: Date | null; allDay: boolean } | null>(null);
  const [taskModal, setTaskModal] = useState<{ task?: Task; initial?: Partial<TaskInput>; defaultType?: Task["type"] } | null>(null);
  const [preview, setPreview] = useState<{ kind: "move" | "replan"; proposal: Proposal } | null>(null);

  // Agenda by default on phones; switch views when crossing the breakpoint.
  useEffect(() => {
    const mq = window.matchMedia(MOBILE);
    const onChange = () => {
      setMobile(mq.matches);
      const next: ViewName = mq.matches ? "listWeek" : "timeGridWeek";
      calRef.current?.getApi().changeView(next);
      setView(next);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const classDeadlines: ClassDeadlineItem[] = useMemo(() => {
    if (role === "Professor") return sections.flatMap((s) => s.deadlines.map((deadline) => ({ deadline, where: s.name })));
    const inPlan = new Set(tasks.map((t) => t.externalId).filter(Boolean));
    return classes
      .filter((c) => c.membership.status === "accepted")
      .flatMap((c) => c.deadlines.filter((d) => !inPlan.has(deadlineExternalId(d.id))).map((deadline) => ({ deadline, where: c.section.subject })));
  }, [role, sections, classes, tasks]);

  const events = useMemo(() => buildEvents({ tasks, plan, prefs, classDeadlines, now }), [tasks, plan, prefs, classDeadlines, now]);
  const missed = useMemo(() => (plan ? missedBlocks(plan.blocks, tasks, now) : []), [plan, tasks, now]);

  // This week's checklist: open work due within 7 days (or overdue) plus recently completed work.
  const checklist = useMemo(
    () =>
      tasks
        .filter((t) => !isFixed(t) && t.sourceStatus !== "removed" && ms(t.deadline) < now + WEEK && (t.progress < 100 || ms(t.deadline) > now - WEEK))
        .sort((a, b) => Number(a.progress >= 100) - Number(b.progress >= 100) || a.deadline.localeCompare(b.deadline)),
    [tasks, now],
  );
  const totalHours = checklist.reduce((s, t) => s + t.estHours, 0);
  const doneHours = checklist.reduce((s, t) => s + t.estHours * (t.progress / 100), 0);
  const weekPct = totalHours ? Math.round((doneHours / totalHours) * 100) : 0;

  const api = () => calRef.current?.getApi();
  const switchView = (name: ViewName) => { api()?.changeView(name); setView(name); };

  const onEventClick = (info: EventClickArg) => {
    const meta = info.event.extendedProps as EventMeta;
    if (meta.kind === "overload") return;
    setSelected({ meta, title: info.event.title, start: info.event.start, end: info.event.end, allDay: info.event.allDay });
  };

  // Dragging only proposes the move: the event snaps back until the preview is applied.
  const onEventDrop = (info: EventDropArg) => {
    const meta = info.event.extendedProps as EventMeta;
    const start = info.event.start;
    const allDay = info.event.allDay;
    info.revert();
    if (meta.kind !== "session" || !start || allDay) return;
    setPreview({ kind: "move", proposal: simulate([{ type: "move_session", blockId: meta.blockId, start: toLocalInput(start) }], snapshot()) });
  };

  const onSelect = (arg: DateSelectArg) => {
    api()?.unselect();
    const hours = arg.allDay ? 2 : Math.max(0.5, (arg.end.getTime() - arg.start.getTime()) / 3_600_000);
    const start = new Date(arg.start);
    if (arg.allDay) start.setHours(18, 0, 0, 0);
    setTaskModal({ defaultType: "Event", initial: { type: "Event", deadline: toLocalInput(start), estHours: hours } });
  };

  const openReplan = () => setPreview({ kind: "replan", proposal: simulate([{ type: "replan" }], snapshot()) });

  const selTask = selected?.meta.taskId ? tasks.find((t) => t.id === selected.meta.taskId) : undefined;
  const selBlock = selected?.meta.blockId ? plan?.blocks.find((b) => b.id === selected.meta.blockId) : undefined;
  const selDone = selected?.meta.kind === "session" ? Boolean(selBlock?.done) || (selTask?.progress ?? 0) >= 100 : (selTask?.progress ?? 0) >= 100;
  const when = (s: { start: Date; end: Date | null; allDay: boolean }) =>
    s.allDay
      ? s.start.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })
      : `${s.start.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })} · ${fmtRange(s.start.getTime(), (s.end ?? s.start).getTime())}`;

  return (
    <div className="page-stack">
      <div className="welcome-row">
        <div><h2>Plan your week</h2><p>{mobile ? "Tap an item for details." : "Drag a planned session to move it — you’ll see a preview first. Select empty time to add an event."}</p></div>
        <div className="action-row">
          <Button variant="secondary" icon="refresh" onClick={openReplan}>{missed.length ? `Replan unfinished (${missed.length})` : "Replan unfinished tasks"}</Button>
          <Button icon="plus" onClick={() => setTaskModal({ defaultType: "Event", initial: { type: "Event" } })}>Add event</Button>
        </div>
      </div>

      <div className="calendar-layout">
        <Card className="calendar-card">
          <div className="calendar-toolbar">
            <div className="segmented">
              {VIEWS.map((v) => <button key={v.name} className={view === v.name ? "active" : ""} onClick={() => switchView(v.name)}>{v.label}</button>)}
            </div>
            <div><button onClick={() => api()?.prev()} aria-label="Previous">‹</button><strong>{title}</strong><button onClick={() => api()?.next()} aria-label="Next">›</button></div>
            <Button variant="ghost" onClick={() => api()?.today()}>Today</Button>
          </div>
          <div className="calendar-legend">
            {LEGEND.map((c) => <span key={c}><i className="dot" style={{ background: CATEGORIES[c].border }} />{CATEGORIES[c].label}</span>)}
          </div>
          {!plan && <div className="notice cal-notice"><Icon name="sparkles" size={16} /><span>No approved plan yet — generate one from the Dashboard to see focus sessions here.</span></div>}
          <div className="fc-wrap">
            <FullCalendar
              ref={calRef}
              plugins={[timeGridPlugin, dayGridPlugin, listPlugin, interactionPlugin]}
              initialView={view}
              headerToolbar={false}
              height={mobile ? "auto" : 660}
              firstDay={1}
              nowIndicator
              allDaySlot
              allDayText="Due"
              slotMinTime="06:00:00"
              slotMaxTime="24:00:00"
              scrollTime={prefs.workStart}
              businessHours={{ daysOfWeek: prefs.workingDays, startTime: prefs.workStart, endTime: prefs.workEnd }}
              dayMaxEvents={3}
              editable={false}
              eventDurationEditable={false}
              selectable={!mobile}
              selectMirror
              select={onSelect}
              eventClick={onEventClick}
              eventDrop={onEventDrop}
              events={events}
              datesSet={(arg) => setTitle(arg.view.title)}
              eventTimeFormat={{ hour: "numeric", minute: "2-digit", meridiem: "short" }}
              slotLabelFormat={{ hour: "numeric", meridiem: "short" }}
              noEventsText="Nothing scheduled this week."
            />
          </div>
        </Card>

        <Card className="checklist">
          <div className="card-heading"><div><span className="kicker">This week</span><h3>Planner checklist</h3></div><strong>{weekPct}%</strong></div>
          <div className="progress"><i style={{ width: `${weekPct}%` }} /></div>
          <small className="checklist-sub">{fmtHours(doneHours)} of {fmtHours(totalHours)} done · {checklist.filter((t) => t.progress >= 100).length}/{checklist.length} tasks</small>
          {checklist.length === 0 && <p className="empty-note">Nothing due in the next 7 days.</p>}
          {checklist.map((t) => {
            const done = t.progress >= 100;
            const due = dueLabel(t.deadline, done);
            return (
              <label key={t.id} className={done ? "is-done" : ""}>
                <input type="checkbox" checked={done} onChange={() => toggleTaskDone(t.id)} />
                <span>{t.title}<em>{done ? "Completed" : `${t.progress}% · ${fmtHours(remainingHours(t))} left`}</em></span>
                <small className={`due-${due.tone}`}>{due.label}</small>
              </label>
            );
          })}
        </Card>
      </div>

      <ClassDeadlines role={role} />

      {selected && (
        <Modal title={selected.meta.kind === "classDeadline" ? selected.title : selTask?.title ?? selected.title} subtitle={when(selected)} onClose={() => setSelected(null)}>
          <div className="event-details">
            <div className="event-badges">
              <Badge tone={toneFor(selected.meta.category)}>{CATEGORIES[selected.meta.category].label}</Badge>
              <Badge tone="gray">{kindLabel[selected.meta.kind]}</Badge>
              {selected.meta.missed && !selDone && <Badge tone="amber">Missed</Badge>}
            </div>
            {selTask && !isFixed(selTask) && (
              <dl>
                <dt>Task</dt><dd>{selTask.type} · {selTask.priority} priority</dd>
                <dt>Deadline</dt><dd>{fmtDay(ms(selTask.deadline))} · {formatTime(selTask.deadline)}</dd>
                <dt>Progress</dt><dd>{selTask.progress}% · {fmtHours(remainingHours(selTask))} left of {fmtHours(selTask.estHours)}</dd>
              </dl>
            )}
            {selTask && isFixed(selTask) && <dl><dt>Type</dt><dd>{selTask.type} — Planova schedules work around it</dd></dl>}
            {selected.meta.where && <dl><dt>Class</dt><dd>{selected.meta.where}</dd></dl>}
            {selected.meta.reason && <p className="event-reason"><Icon name="sparkles" size={13} /> {selected.meta.reason}</p>}
            {selected.meta.notes && <p className="event-notes">{selected.meta.notes}</p>}
          </div>
          <div className="modal-actions">
            {selected.meta.kind === "session" && selBlock && <Button variant="secondary" icon="check" onClick={() => { toggleBlockDone(selBlock.id); setSelected(null); }}>{selBlock.done ? "Mark not done" : "Mark done"}</Button>}
            {selected.meta.kind === "deadline" && selTask && <Button variant="secondary" icon="check" onClick={() => { toggleTaskDone(selTask.id); setSelected(null); }}>{selDone ? "Reopen task" : "Mark done"}</Button>}
            {selTask && <Button icon="pencil" onClick={() => { setTaskModal({ task: selTask }); setSelected(null); }}>Edit</Button>}
            {selected.meta.kind === "classDeadline" && role === "Student" && (
              <Button icon="plus" onClick={() => { const input = deadlineTaskInput(selected.meta.deadlineId); setSelected(null); if (input) setTaskModal({ initial: input, defaultType: "Class deadline" }); }}>Add to my plan</Button>
            )}
            {selected.meta.kind === "classDeadline" && role === "Professor" && <Button icon="users" onClick={() => setPage("My Sections")}>Manage in My Sections</Button>}
          </div>
        </Modal>
      )}

      {preview?.kind === "move" && (
        <PreviewModal title="Move this session?" subtitle="Nothing changes until you apply." initial={preview.proposal} onClose={() => setPreview(null)} />
      )}
      {preview?.kind === "replan" && (
        <PreviewModal
          title="Replan unfinished tasks"
          subtitle={`${missed.length ? `${missed.length} missed session${missed.length === 1 ? "" : "s"}. ` : ""}Completed sessions stay as they are.`}
          initial={preview.proposal}
          onClose={() => setPreview(null)}
        >
          {(p) =>
            p.planAfter && p.planAfter.length > 0 && (
              <div className="replan-list">
                <span className="proposal-label">New sessions</span>
                {p.planAfter.slice(0, 10).map((b) => <div key={b.id}><span>{fmtDay(ms(b.start))} {fmtRange(ms(b.start), ms(b.end))}</span><strong>{b.title}</strong></div>)}
                {p.planAfter.length > 10 && <small>+{p.planAfter.length - 10} more</small>}
              </div>
            )
          }
        </PreviewModal>
      )}
      {taskModal && <TaskModal task={taskModal.task} initial={taskModal.initial} defaultType={taskModal.defaultType} onClose={() => setTaskModal(null)} />}
    </div>
  );
}
