import { useEffect, useRef, useState } from "react";
import { undoChange, useCurrentUser, usePrefs, type UndoRecord } from "../services/store";
import { applyProposal, clearPending, respond, type Proposal } from "../services/assistant";
import { onOpenAssistant } from "../utils/assistantBus";
import { isLimited, modelChain, modelLabel, useGeminiStatus } from "../services/geminiModels";
import Icon from "./Icon";
import ProposalCard from "./ProposalCard";

interface Message {
  id: number;
  role: "user" | "assistant";
  text: string;
  source?: "gemini" | "offline";
  model?: string;
  quota?: boolean;
  note?: string;
  proposal?: Proposal;
  status?: "pending" | "applied" | "cancelled" | "undone";
  stale?: boolean;
  undo?: UndoRecord;
  undoNote?: string;
}

const PROFESSOR_SUGGESTIONS = ["Post a quiz to BSIT 3A on Friday", "How many students do I handle?", "What deadlines did I post this week?", "How busy is my week?"];
const SUGGESTIONS = ["Can I fit a 3-hour project this week?", "Why is Friday so packed?", "I have work Saturday 2–8 PM", "Gala Friday night", "How’s my week?", "Replan unfinished tasks"];
const GREETING = "Hi! I can help you plan without overloading your week. Ask about your workload, add events in plain words, or check new work — I’ll always show a preview before changing anything.";

export default function AIAssistant() {
  const prefs = usePrefs();
  const user = useCurrentUser();
  const gemini = useGeminiStatus();
  const chain = modelChain(prefs);
  const allLimited = Boolean(prefs.geminiKey) && chain.every((m) => isLimited(m));
  const activeModel = chain.find((m) => !isLimited(m));
  const headerModel = gemini.lastModel && chain.includes(gemini.lastModel) && !isLimited(gemini.lastModel) ? gemini.lastModel : activeModel;
  const suggestions = user?.role === "Professor" ? PROFESSOR_SUGGESTIONS : SUGGESTIONS;
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [queued, setQueued] = useState<string | null>(null);
  const nextId = useRef(1);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Other screens (e.g. burnout support → "Adjust my schedule") can open the assistant with a prompt.
  useEffect(() => onOpenAssistant((prompt) => { setOpen(true); if (prompt) setQueued(prompt); }), []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  // Lock page scroll behind the full-screen sheet on mobile.
  useEffect(() => {
    if (!open || !window.matchMedia("(max-width: 760px)").matches) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    const history = messages.map((m) => ({ role: m.role, text: m.text }));
    setMessages((ms) => [...ms, { id: nextId.current++, role: "user", text: q }]);
    setBusy(true);
    try {
      const turn = await respond(q, history);
      setMessages((ms) => [...ms, { id: nextId.current++, role: "assistant", text: turn.reply, source: turn.source, model: turn.model, quota: turn.quota, note: turn.note, proposal: turn.proposal ?? undefined, status: turn.proposal ? "pending" : undefined }]);
    } catch {
      setMessages((ms) => [...ms, { id: nextId.current++, role: "assistant", text: "Something went wrong on my side. Nothing was changed — please try again." }]);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (open && queued && !busy) {
      setQueued(null);
      send(queued);
    }
  }, [open, queued, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const undo = (m: Message) => {
    if (!m.undo) return;
    const r = undoChange(m.undo);
    update(m.id, {
      status: "undone",
      undo: undefined,
      undoNote: r.skipped ? `Undone, except ${r.skipped} item${r.skipped === 1 ? "" : "s"} that changed afterwards (left as they are).` : "Undone — everything is back the way it was.",
    });
  };

  const update = (id: number, patch: Partial<Message>) => setMessages((ms) => ms.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  const apply = (m: Message) => {
    const result = applyProposal(m.proposal);
    if ("updated" in result) update(m.id, { proposal: result.updated, stale: true });
    else update(m.id, { status: "applied", stale: false, undo: result.undo, undoNote: undefined });
  };

  return (
    <>
      {!open && <button className="ai-fab" onClick={() => setOpen(true)} aria-label="Ask Planova"><Icon name="sparkles" /><span>Ask Planova</span></button>}
      {open && (
        <div className="ai-panel" role="dialog" aria-label="Planova Assistant">
          <div className="ai-header">
            <div className="logo-mark"><Icon name="sparkles" /></div>
            <div><strong>Planova Assistant</strong><span title={chain.join(" → ")}>{!prefs.geminiKey ? "Offline mode · rule-based planning" : allLimited ? "Offline mode · daily Gemini limit reached" : `Gemini · ${modelLabel(headerModel)}`}</span></div>
            {messages.length > 0 && <button onClick={() => { setMessages([]); clearPending(); }} aria-label="Clear chat" title="Clear chat"><Icon name="refresh" size={14} /></button>}
            <button onClick={() => setOpen(false)} aria-label="Close">×</button>
          </div>
          <div className="ai-messages" ref={listRef} aria-live="polite">
            <div className="ai-bubble">{GREETING}</div>
            {messages.length === 0 && (
              <>
                <span className="suggest-label">TRY ASKING</span>
                {suggestions.map((x) => <button onClick={() => send(x)} key={x}>{x}</button>)}
              </>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`ai-msg ${m.role}`}>
                <div className={`ai-bubble ${m.role === "user" ? "user" : ""}`}>{m.text}</div>
                {m.role === "assistant" && (m.source || m.note) && (
                  <small className={`ai-source ${m.quota ? "quota" : ""}`}>
                    {m.source === "gemini" ? <><Icon name="sparkles" size={10} /> {modelLabel(m.model) || "Gemini"}</> : "Offline assistant"}
                    {m.note && ` · ${m.note}`}
                  </small>
                )}
                {m.proposal && <ProposalCard proposal={m.proposal} status={m.status} stale={m.stale} note={m.undoNote} onApply={() => apply(m)} onCancel={() => update(m.id, { status: "cancelled" })} onUndo={m.undo ? () => undo(m) : undefined} />}
              </div>
            ))}
            {busy && <div className="ai-bubble typing" aria-label="Planova is thinking"><i /><i /><i /></div>}
          </div>
          <form className="ai-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            <input ref={inputRef} placeholder="Ask about your week..." value={input} onChange={(e) => setInput(e.target.value)} aria-label="Message" />
            <button type="submit" disabled={busy || !input.trim()} aria-label="Send"><Icon name="arrow" /></button>
          </form>
          <small>Nothing changes without your confirmation.</small>
        </div>
      )}
    </>
  );
}
