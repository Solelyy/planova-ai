import { useEffect, useRef, useState } from "react";
import {
  createSection, decideMembership, deletePostedDeadline, deleteSection, initials, inviteLink, postDeadline, removeFromSection,
  useMySections, type SectionView,
} from "../services/store";
import { dueLabel, formatTime } from "../utils/dates";
import Badge from "../components/Badge";
import Button from "../components/Button";
import Card from "../components/Card";
import CopyLinkButton from "../components/CopyLinkButton";
import Field from "../components/Field";
import FormError from "../components/FormError";
import Icon from "../components/Icon";
import Modal from "../components/Modal";
import SelectField from "../components/SelectField";
import RosterCard, { takeRosterFilter } from "../components/RosterCard";

const fmtDue = (due: string) => `${new Date(due).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} · ${formatTime(due)}`;

function PendingRows({ section }: { section: SectionView }) {
  return (
    <>
      {section.pending.map((m) => (
        <div className="pending-row" key={m.id}>
          <span><i>{initials(m.student.name)}</i><strong>{m.student.name}<small>Pending request · {m.student.section || m.student.program || m.student.email}</small></strong></span>
          <div>
            <Button variant="ghost" onClick={() => decideMembership(m.id, false)}>Decline</Button>
            <Button onClick={() => decideMembership(m.id, true)}>Accept</Button>
          </div>
        </div>
      ))}
    </>
  );
}

function SectionDetail({ section, onClose }: { section: SectionView; onClose: () => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const link = inviteLink(section.code);
  return (
    <Modal title={`${section.name} · ${section.subject}`} subtitle={`${section.accepted.length} accepted student${section.accepted.length === 1 ? "" : "s"} · ${section.pending.length} pending`} onClose={onClose}>
      <div className="invite-code">
        <span><small>Invite code</small><strong>{section.code}</strong></span>
        <CopyLinkButton text={link} />
      </div>
      <input className="invite-link-field" readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Invite link" />

      {section.pending.length > 0 && <h4 className="detail-heading">Pending requests</h4>}
      <PendingRows section={section} />

      <h4 className="detail-heading">Roster</h4>
      {section.accepted.length === 0 && <p className="empty-note">No students yet. Share the invite link or code.</p>}
      <div className="roster">
        {section.accepted.map((m) => (
          <div key={m.id}>
            <span className="avatar small">{initials(m.student.name)}</span>
            <p><strong>{m.student.name}</strong><small>{[m.student.program, m.student.section].filter(Boolean).join(" · ") || m.student.email}</small></p>
            {confirm === m.id
              ? <Button variant="danger" onClick={() => { removeFromSection(m.id); setConfirm(null); }}>Confirm</Button>
              : <Button variant="ghost" onClick={() => setConfirm(m.id)}>Remove</Button>}
          </div>
        ))}
      </div>

      <h4 className="detail-heading">Posted deadlines</h4>
      {section.deadlines.length === 0 && <p className="empty-note">Nothing posted yet.</p>}
      <div className="roster">
        {section.deadlines.map((d) => {
          const due = dueLabel(d.due);
          return (
            <div key={d.id}>
              <span className="option-icon amber"><Icon name="calendar" size={16} /></span>
              <p><strong>{d.kind ? `${d.kind[0].toUpperCase()}${d.kind.slice(1)}: ` : ""}{d.title}</strong><small>{fmtDue(d.due)}{d.endsAt ? `–${formatTime(d.endsAt)}` : ""}{d.notes ? ` · ${d.notes}` : ""}</small></p>
              <Badge tone={due.tone}>{due.label}</Badge>
              <button className="icon-only" aria-label="Delete deadline" onClick={() => deletePostedDeadline(d.id)}><Icon name="trash" size={15} /></button>
            </div>
          );
        })}
      </div>

      <div className="modal-actions">
        {confirm === "section"
          ? <Button variant="danger" icon="trash" className="mr-auto" onClick={() => { deleteSection(section.id); onClose(); }}>Delete section, roster & deadlines</Button>
          : <Button variant="ghost" icon="trash" className="mr-auto" onClick={() => setConfirm("section")}>Delete section</Button>}
        <Button onClick={onClose}>Done</Button>
      </div>
    </Modal>
  );
}

export default function Sections() {
  const sections = useMySections();
  const [rosterFilter] = useState(takeRosterFilter);
  const rosterRef = useRef<HTMLElement>(null);
  const pendingRef = useRef<HTMLDivElement>(null);
  // Arriving from the Dashboard's "My students" card: jump to the filtered roster (or to pending requests).
  useEffect(() => {
    if (!rosterFilter) return;
    const target = rosterFilter.pending ? pendingRef.current : rosterRef.current;
    setTimeout(() => target?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }, [rosterFilter]);
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ name: "", subject: "" });
  const [createError, setCreateError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [post, setPost] = useState({ sectionId: "", title: "", date: "", notes: "" });
  const [postError, setPostError] = useState<string | null>(null);
  const [posted, setPosted] = useState<string | null>(null);

  const detail = sections.find((s) => s.id === detailId);
  const postSectionId = post.sectionId || sections[0]?.id || "";

  const submitCreate = () => {
    const r = createSection(createForm.name, createForm.subject);
    if (!r.ok) return setCreateError(r.error);
    setCreateOpen(false);
    setCreateForm({ name: "", subject: "" });
    setDetailId(r.section.id);
  };

  const submitPost = () => {
    setPosted(null);
    const r = postDeadline(postSectionId, post.title, post.date ? `${post.date}T23:59` : "", post.notes);
    if (!r.ok) return setPostError(r.error);
    const s = sections.find((x) => x.id === postSectionId);
    setPostError(null);
    setPosted(`Posted to ${s?.name}. Accepted students can now add it to their plan.`);
    setPost({ sectionId: postSectionId, title: "", date: "", notes: "" });
  };

  return (
    <div className="page-stack">
      <div className="welcome-row">
        <div><h2>My sections</h2><p>Manage students and post deadlines that flow into their planners.</p></div>
        <Button icon="plus" onClick={() => { setCreateError(null); setCreateOpen(true); }}>Create section</Button>
      </div>

      {sections.length === 0 ? (
        <Card className="empty-card">
          <div className="option-icon blue"><Icon name="users" /></div>
          <h3>No sections yet</h3>
          <p>Create a section to get an invite code and link for your students.</p>
          <Button icon="plus" onClick={() => setCreateOpen(true)}>Create your first section</Button>
        </Card>
      ) : (
        <div className="section-grid" ref={pendingRef}>
          {sections.map((s, i) => (
            <Card className="section-card" key={s.id}>
              <div className={`section-cover s${i % 2}`}><span>{s.name}</span><Icon name="users" size={36} /></div>
              <div className="section-content">
                <div className="section-badges">
                  <Badge tone={i % 2 ? "purple" : "blue"}>{s.subject}</Badge>
                  {s.pending.length > 0 && <Badge tone="amber">{s.pending.length} pending</Badge>}
                </div>
                <h3>{s.name}</h3>
                <p><Icon name="users" size={16} /> {s.accepted.length} accepted student{s.accepted.length === 1 ? "" : "s"} · {s.deadlines.length} posted deadline{s.deadlines.length === 1 ? "" : "s"}</p>
                <div className="invite-code">
                  <span><small>Invite code</small><strong>{s.code}</strong></span>
                  <CopyLinkButton text={inviteLink(s.code)} />
                </div>
                <PendingRows section={s} />
                <Button variant="secondary" className="full" onClick={() => setDetailId(s.id)}>Open section <Icon name="arrow" size={15} /></Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {sections.length > 0 && <RosterCard ref={rosterRef} initial={rosterFilter} />}

      <Card className="post-deadline">
        <div><span className="kicker">Share with your sections</span><h3>Post a deadline</h3><p>Students can add it to their personal plan without exposing their schedules.</p></div>
        <form onSubmit={(e) => { e.preventDefault(); submitPost(); }}>
          <div className="form-grid">
            <SelectField label="Section" options={sections.length ? sections.map((s) => ({ value: s.id, label: `${s.name} · ${s.subject}` })) : [{ value: "", label: "Create a section first" }]} value={postSectionId} onChange={(sectionId) => setPost((p) => ({ ...p, sectionId }))} />
            <Field label="Title" placeholder="e.g. Midterm project" value={post.title} onChange={(title) => setPost((p) => ({ ...p, title }))} />
            <Field label="Date" type="date" value={post.date} onChange={(date) => setPost((p) => ({ ...p, date }))} />
            <Field label="Notes" placeholder="Optional instructions" value={post.notes} onChange={(notes) => setPost((p) => ({ ...p, notes }))} />
          </div>
          <FormError message={postError} />
          {posted && <div className="inline-notice post-ok"><Icon name="check" size={16} /><span>{posted}</span></div>}
        </form>
        <Button disabled={!sections.length} onClick={submitPost}>Post deadline</Button>
      </Card>

      {createOpen && (
        <Modal title="Create a section" subtitle="You can invite students after creating it." onClose={() => setCreateOpen(false)}>
          <form onSubmit={(e) => { e.preventDefault(); submitCreate(); }}>
            <div className="form-stack">
              <Field label="Section name" placeholder="e.g. BSIT 3A" value={createForm.name} onChange={(name) => setCreateForm((f) => ({ ...f, name }))} required />
              <Field label="Subject" placeholder="e.g. Web Systems" value={createForm.subject} onChange={(subject) => setCreateForm((f) => ({ ...f, subject }))} required />
            </div>
            <FormError message={createError} />
            <div className="modal-actions">
              <Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button type="submit">Create section</Button>
            </div>
          </form>
        </Modal>
      )}
      {detail && <SectionDetail section={detail} onClose={() => setDetailId(null)} />}
    </div>
  );
}
