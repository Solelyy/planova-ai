import { useEffect, useState } from "react";
import { notify, playChime } from "../utils/chime";
import { pauseFocusForBreak } from "../services/focus";
import Button from "./Button";
import Modal from "./Modal";

const PROMPTS = ["Stand up and stretch your shoulders", "Drink a glass of water", "Look at something 20 feet away", "Take five slow breaths", "Step away from all screens"];

/** Built-in 2 or 5 minute recovery break with a gentle chime at the end. */
export default function RecoveryBreak({ onClose }: { onClose: () => void }) {
  const [length, setLength] = useState(5);
  const [left, setLeft] = useState(5 * 60);
  const [running, setRunning] = useState(false);
  const done = left === 0;

  useEffect(() => {
    if (!running) return;
    const endAt = Date.now() + left * 1000; // wall-clock based so background tabs stay accurate
    const id = setInterval(() => {
      const remaining = Math.max(0, Math.round((endAt - Date.now()) / 1000));
      setLeft(remaining);
      if (remaining === 0) {
        clearInterval(id);
        setRunning(false);
        playChime();
        notify("Recovery break complete", "Welcome back. Ease into your next task.");
      }
    }, 250);
    return () => clearInterval(id);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (min: number) => { setLength(min); setLeft(min * 60); setRunning(false); };
  const pct = 100 - (left / (length * 60)) * 100;
  const prompt = PROMPTS[Math.floor(((length * 60 - left) / 30) % PROMPTS.length)];

  return (
    <Modal title="Recovery Break" subtitle="A short, screen-light reset. Your focus timer and plan stay as they are." onClose={onClose}>
      <div className="break-body">
        <div className="segmented">
          {[2, 5].map((m) => <button key={m} className={length === m ? "active" : ""} onClick={() => pick(m)}>{m} min</button>)}
        </div>
        <div className={`timer-ring break-ring ${running ? "running" : ""}`} style={{ background: `conic-gradient(var(--green) 0 ${pct}%, #edf0f4 ${pct}%)` }}>
          <div><span>{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span><small>{done ? "WELCOME BACK" : running ? "BREATHE" : "READY"}</small></div>
        </div>
        <p className="break-prompt">{done ? "Nice reset. Ease back in with your smallest next step." : running ? prompt : "Pick a length and press Start. A soft chime plays when it’s over."}</p>
        <div className="timer-actions">
          <Button variant="secondary" icon="refresh" onClick={() => pick(length)}>Reset</Button>
          {done
            ? <Button icon="check" onClick={onClose}>Done</Button>
            : <Button icon={running ? "pause" : "play"} onClick={() => { if (!running) pauseFocusForBreak(); setRunning(!running); }}>{running ? "Pause" : "Start break"}</Button>}
        </div>
      </div>
    </Modal>
  );
}
