import { useEffect, useState } from "react";
import Button from "./Button";
import Modal from "./Modal";

const FEELINGS = ["Okay", "Tired", "Stressed", "Overwhelmed"];
const NEEDS = [
  { id: "break", label: "A short break" },
  { id: "fewer", label: "Fewer tasks today" },
  { id: "talk", label: "Someone to talk to" },
  { id: "rest", label: "Rest / sleep earlier" },
];

/** One-minute pause: guided breathing + naming what you need. Nothing is saved. */
export default function QuickCheck({ onClose, onBreak, onAdjust, onTalk }: { onClose: () => void; onBreak: () => void; onAdjust: () => void; onTalk: () => void }) {
  const [seconds, setSeconds] = useState(60);
  const [feeling, setFeeling] = useState<string | null>(null);
  const [need, setNeed] = useState<string | null>(null);

  useEffect(() => {
    if (seconds <= 0) return;
    const id = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);

  const phase = (60 - seconds) % 10 < 4 ? "Breathe in" : (60 - seconds) % 10 < 5 ? "Hold" : "Breathe out";

  return (
    <Modal title="Quick 1-minute check" subtitle="Pause, breathe, and name what you need. Nothing here is saved or shared." onClose={onClose}>
      <div className="quick-check">
        <div className={`breath ${seconds > 0 ? "on" : ""}`}><span>{seconds > 0 ? phase : "Done"}</span><small>{seconds > 0 ? `${seconds}s` : "Nice pause"}</small></div>
        <span className="quick-label">Right now I feel…</span>
        <div className="chip-row">{FEELINGS.map((f) => <button key={f} className={feeling === f ? "active" : ""} onClick={() => setFeeling(f)}>{f}</button>)}</div>
        <span className="quick-label">What would help most?</span>
        <div className="chip-row">{NEEDS.map((n) => <button key={n.id} className={need === n.id ? "active" : ""} onClick={() => setNeed(n.id)}>{n.label}</button>)}</div>
        {need && (
          <div className="quick-suggest">
            {need === "break" && <><p>Let’s take a real break — away from screens if you can.</p><Button icon="timer" onClick={onBreak}>Start Recovery Break</Button></>}
            {need === "fewer" && <><p>Planova can show a lighter plan for what’s left. You’ll see a preview first.</p><Button icon="sparkles" onClick={onAdjust}>Adjust my schedule</Button></>}
            {need === "talk" && <><p>Talking helps. You can request a follow-up from QCU Guidance with your next check-in, or call NCMH 1553 anytime (24/7).</p><div className="action-row"><Button variant="secondary" onClick={onTalk}>Request a follow-up</Button><a className="btn btn-primary" href="tel:1553">Call 1553</a></div></>}
            {need === "rest" && <><p>Protecting rest is part of the plan. Keep tonight light — move a non-urgent task if needed.</p><Button variant="secondary" icon="sparkles" onClick={onAdjust}>Lighten tonight</Button></>}
          </div>
        )}
        {feeling === "Overwhelmed" && !need && <p className="quick-soft">That’s a lot to carry. You don’t have to sort it out alone — Guidance and NCMH 1553 are there for you.</p>}
      </div>
    </Modal>
  );
}
