import { useState, type ReactNode } from "react";
import { openAssistant } from "../utils/assistantBus";
import QuickCheck from "./QuickCheck";
import RecoveryBreak from "./RecoveryBreak";

export type SupportAction = "quick" | "break" | "adjust";

/**
 * Burnout support actions shared by the Dashboard banner and the Wellness page.
 * Render the returned `modals` once; call `run(action)` from buttons.
 */
export function useSupportTools(onTalk: () => void): { run: (a: SupportAction) => void; modals: ReactNode } {
  const [open, setOpen] = useState<"quick" | "break" | null>(null);
  const adjust = () => { setOpen(null); openAssistant("Replan unfinished tasks"); };
  const run = (a: SupportAction) => (a === "adjust" ? adjust() : setOpen(a));
  const modals = (
    <>
      {open === "quick" && <QuickCheck onClose={() => setOpen(null)} onBreak={() => setOpen("break")} onAdjust={adjust} onTalk={() => { setOpen(null); onTalk(); }} />}
      {open === "break" && <RecoveryBreak onClose={() => setOpen(null)} />}
    </>
  );
  return { run, modals };
}

export default function SupportButtons({ run }: { run: (a: SupportAction) => void }) {
  return (
    <div className="support-actions">
      <button onClick={() => run("quick")}>Quick 1-min check</button>
      <button onClick={() => run("break")}>Recovery break</button>
      <button className="primary" onClick={() => run("adjust")}>Adjust my schedule</button>
    </div>
  );
}
