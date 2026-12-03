import { useState } from "react";
import { updatePrefs, usePrefs } from "../services/store";
import { clearLimits, DEFAULT_CHAIN, limitFor, listModels, modelChain, modelLabel, useGeminiStatus } from "../services/geminiModels";
import Badge from "./Badge";
import Button from "./Button";
import Icon from "./Icon";

const MODEL_ID = /^[a-z0-9][a-z0-9._-]*$/i;

/** Primary model + ordered fallbacks, chosen from the live models list (or typed in). */
export default function GeminiModelSettings() {
  const prefs = usePrefs();
  const status = useGeminiStatus();
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [custom, setCustom] = useState("");
  const [toAdd, setToAdd] = useState("");

  const chain = modelChain(prefs);
  const usingDefaults = !prefs.geminiModel && !prefs.geminiFallbacks.length;
  const models = status.models;
  const setChain = (next: string[]) => updatePrefs({ geminiModel: next[0] ?? "", geminiFallbacks: next.slice(1) });
  const option = (id: string) => ({ id, label: models.some((m) => m.id === id) ? `${modelLabel(id)} · ${id}` : id });

  const load = async () => {
    setLoading(true);
    setMsg(null);
    try {
      const list = await listModels(prefs.geminiKey);
      setMsg(`${list.length} models available for this key.`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const useCustom = () => {
    const id = custom.trim().replace(/^models\//, "");
    if (!MODEL_ID.test(id)) return setMsg("Model IDs look like “gemini-2.5-flash” — letters, numbers, dots and dashes.");
    setChain([id, ...chain.filter((m) => m !== id)]);
    setCustom("");
    setMsg(null);
  };

  const move = (i: number, dir: -1 | 1) => {
    const next = [...chain];
    const j = i + dir;
    if (j < 1 || j >= next.length) return; // index 0 is the primary; reorder fallbacks only
    [next[i], next[j]] = [next[j], next[i]];
    setChain(next);
  };

  const limitBadge = (id: string) => {
    const l = limitFor(id);
    if (!l) return null;
    const at = new Date(l.until).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    return <Badge tone="amber">{l.daily ? `Daily limit · resets ${at}` : `Rate-limited until ${at}`}</Badge>;
  };

  const anyLimited = chain.some((m) => limitFor(m));
  const addable = models.filter((m) => !chain.includes(m.id));

  return (
    <div className="model-settings">
      <div className="model-row">
        <span className="quick-label">Model</span>
        <button className="link-button" onClick={load} disabled={loading}><Icon name="refresh" size={12} /> {loading ? "Loading…" : models.length ? "Refresh model list" : "Load models from Gemini"}</button>
      </div>
      <div className="model-primary">
        <select value={chain[0]} onChange={(e) => setChain([e.target.value, ...chain.filter((m) => m !== e.target.value)])} aria-label="Primary Gemini model">
          {[...new Set([chain[0], ...models.map((m) => m.id)])].map((id) => <option key={id} value={id}>{option(id).label}</option>)}
        </select>
        {limitBadge(chain[0])}
      </div>
      <form className="model-custom" onSubmit={(e) => { e.preventDefault(); useCustom(); }}>
        <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Or type a model ID (from the models list)" spellCheck={false} aria-label="Custom model ID" />
        <Button type="submit" variant="secondary" disabled={!custom.trim()}>Use</Button>
      </form>

      <span className="quick-label">When a model hits its limit, try next</span>
      <div className="model-chain">
        {chain.slice(1).map((id, k) => {
          const i = k + 1;
          return (
            <div key={id}>
              <b>{i}</b>
              <span>{option(id).label}</span>
              {limitBadge(id)}
              <button onClick={() => move(i, -1)} disabled={i === 1} aria-label="Move up">↑</button>
              <button onClick={() => move(i, 1)} disabled={i === chain.length - 1} aria-label="Move down">↓</button>
              <button onClick={() => setChain(chain.filter((m) => m !== id))} aria-label={`Remove ${id}`}>×</button>
            </div>
          );
        })}
        <div className="model-offline"><b>{chain.length}</b><span>Offline planner &amp; assistant (always available)</span></div>
      </div>
      {addable.length > 0 && (
        <div className="model-add">
          <select value={toAdd} onChange={(e) => setToAdd(e.target.value)} aria-label="Add fallback model">
            <option value="">Add a fallback model…</option>
            {addable.map((m) => <option key={m.id} value={m.id}>{m.displayName} · {m.id}</option>)}
          </select>
          <Button variant="secondary" icon="plus" disabled={!toAdd} onClick={() => { setChain([...chain, toAdd]); setToAdd(""); }}>Add</Button>
        </div>
      )}
      {!models.length && <small className="setting-msg">Load the list to pick exact model IDs your key can use. Until then Planova tries {DEFAULT_CHAIN.join(" → ")}.</small>}
      {msg && <small className="setting-msg">{msg}</small>}
      <small className="setting-msg">
        Order: {chain.map((m) => modelLabel(m)).join(" → ")} → offline.
        {anyLimited && <> · <button className="link-button" onClick={clearLimits}>Clear limit flags</button></>}
        {!usingDefaults && <> · <button className="link-button" onClick={() => updatePrefs({ geminiModel: "", geminiFallbacks: [] })}>Reset</button></>}
      </small>
    </div>
  );
}
