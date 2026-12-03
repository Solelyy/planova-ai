import { useState } from "react";
import { toLocalInput, useMyTasks, usePrefs, type TaskInput } from "../services/store";
import { checkFit, fmtDay, fmtHours, parseCommitment, type FitResult } from "../services/scheduler";
import { explainFit, parseCommitmentAI } from "../services/ai";
import Badge from "./Badge";
import Button from "./Button";
import Card from "./Card";
import Icon from "./Icon";

export default function FitCheck({ onAddTask }: { onAddTask: (initial: Partial<TaskInput>) => void }) {
  const tasks = useMyTasks();
  const prefs = usePrefs();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FitResult | null>(null);
  const [aiText, setAiText] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  const check = async () => {
    if (!text.trim()) return setHint("Describe the commitment, e.g. “3-hour group project by Friday”.");
    setBusy(true);
    setHint(null);
    setResult(null);
    setAiText(null);
    const now = Date.now();
    const parsed = parseCommitment(text, prefs, now);
    let { hours, deadline, title } = parsed;
    if (hours === undefined) {
      const ai = await parseCommitmentAI(text, prefs, now);
      if (ai?.hours) {
        hours = ai.hours;
        title = ai.title;
        if (!parsed.deadlineGiven && ai.deadline) deadline = ai.deadline;
      }
    }
    if (!hours) {
      setBusy(false);
      return setHint("How long will it take? Add an estimate like “3 hours” or “90 min”.");
    }
    const fit = checkFit({ title, hours, deadline }, tasks, prefs, now);
    setResult(fit);
    setBusy(false);
    explainFit(fit, prefs, now).then(setAiText);
  };

  return (
    <Card className="fit-card">
      <div className="fit-icon"><Icon name="brain" /></div>
      <span className="kicker">Workload intelligence</span>
      <h3>Can I take this on?</h3>
      <p>Test a new commitment against your real availability.</p>
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); check(); }}>
        <input placeholder="e.g. 3-hour group project by Friday" value={text} onChange={(e) => { setText(e.target.value); setHint(null); }} aria-label="New commitment" />
        <Button type="submit" disabled={busy}>{busy ? "…" : "Check"}</Button>
      </form>
      {hint && <small className="setting-msg">{hint}</small>}
      {result && (
        <div className={`fit-result fit-${result.tone}`}>
          <div className="fit-result-head">
            <Badge tone={result.tone}>{result.verdict}</Badge>
            <small>{result.title} · {fmtHours(result.hours)} · due {fmtDay(result.deadline)}</small>
          </div>
          <span>{aiText ?? result.reason}</span>
          {aiText && <small className="ai-tag"><Icon name="sparkles" size={11} /> Explained by Gemini · verdict from your real availability</small>}
          {result.bestWindow && result.verdict !== "Overload" && <small><strong>Best window:</strong> {result.bestWindow}</small>}
          {result.verdict !== "Overload" && (
            <button className="text-button" onClick={() => onAddTask({ title: result.title, estHours: Math.round(result.hours * 4) / 4, deadline: toLocalInput(new Date(result.deadline)) })}>
              Add as task <Icon name="arrow" size={15} />
            </button>
          )}
        </div>
      )}
    </Card>
  );
}
