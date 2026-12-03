import type { Proposal } from "../services/assistant";
import { fmtDay, fmtRange, ms } from "../services/scheduler";
import Badge from "./Badge";
import Button from "./Button";
import Icon from "./Icon";

export type ProposalStatus = "pending" | "applied" | "cancelled" | "undone";

const slot = (s: { start: string; end: string }) => `${fmtDay(ms(s.start))} ${fmtRange(ms(s.start), ms(s.end))}`;

/** Preview of a simulated change. Nothing is written until onApply. */
export default function ProposalCard({ proposal: p, status = "pending", stale, note, onApply, onCancel, onUndo }: { proposal: Proposal; status?: ProposalStatus; stale?: boolean; note?: string; onApply: () => void; onCancel: () => void; onUndo?: () => void }) {
  const loadTone = p.loadAfter > 95 ? "red" : p.loadAfter > 75 ? "amber" : "green";
  return (
    <div className={`proposal is-${status}`}>
      <Badge tone={status === "applied" ? "green" : status === "cancelled" || status === "undone" ? "gray" : "amber"}>
        {status === "applied" ? <><Icon name="check" size={11} /> Applied</> : status === "cancelled" ? "Cancelled" : status === "undone" ? "Undone" : "Proposed change"}
      </Badge>
      <strong>{p.headline}</strong>
      {p.diffs.length > 0 && (
        <div className="proposal-diffs">
          {p.diffs.map((d, i) => (
            <div key={i}>
              <span className="proposal-label">{d.label}</span>
              {d.before && <del>{d.before}</del>}
              {d.after ? <b>{d.before ? "→ " : "+ "}{d.after}</b> : <em>Removed</em>}
            </div>
          ))}
        </div>
      )}
      {p.lines.length > 0 && <ul className="proposal-lines">{p.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
      {p.audience.map((a) => <p key={a} className="impact-audience"><Icon name="users" size={12} /> {a}</p>)}
      {p.moves.length > 0 && (
        <div className="proposal-moves">
          <span className="proposal-label">{p.moves.length} planned session{p.moves.length === 1 ? "" : "s"} clash{p.moves.length === 1 ? "es" : ""} and will move</span>
          {p.moves.map((mv) => (
            <div key={mv.blockId}>
              <span>{mv.title}</span>
              <del>{slot(mv.from)}</del>
              <strong className={!mv.to || mv.late ? "warn" : ""}>{mv.to ? `→ ${slot(mv.to)}${mv.late ? " (after deadline)" : ""}` : "→ no free slot — will be dropped"}</strong>
            </div>
          ))}
        </div>
      )}
      <div className="proposal-impact">
        <span>Weekly load</span>
        <b>{p.loadBefore}% → <em className={`tone-${loadTone}`}>{p.loadAfter}%</em></b>
        <small>{p.statusAfter}</small>
      </div>
      {p.newConflicts.map((c) => <p key={c} className="impact-warn"><Icon name="warning" size={12} /> {c}</p>)}
      {p.resolvedConflicts.map((c) => <p key={c} className="impact-ok"><Icon name="check" size={12} /> Resolves: {c}</p>)}
      {p.errors.map((e) => <p key={e} className="impact-warn">{e}</p>)}
      {stale && <p className="impact-warn">Your schedule changed since this preview — review the updated version.</p>}
      {note && <p className="impact-note">{note}</p>}
      {status === "applied" && onUndo && (
        <div><Button variant="secondary" icon="refresh" onClick={onUndo}>Undo</Button></div>
      )}
      {status === "pending" && (
        <div>
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button onClick={onApply} disabled={p.errors.length > 0} icon="check">Apply</Button>
        </div>
      )}
    </div>
  );
}
