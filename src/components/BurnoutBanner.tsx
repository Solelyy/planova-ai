import type { BurnoutSignal } from "../services/wellness";
import Badge from "./Badge";
import Card from "./Card";
import Icon from "./Icon";
import SupportButtons, { type SupportAction } from "./SupportTools";

/** Shown only when the workload is Overloaded or the last check-in showed high stress / low energy. */
export default function BurnoutBanner({ signal, run }: { signal: BurnoutSignal; run: (a: SupportAction) => void }) {
  if (!signal.active) return null;
  return (
    <Card className="support-banner burnout-banner">
      <div className="support-graphic"><Icon name="heart" /></div>
      <div>
        <Badge tone="purple">Burnout support</Badge>
        <h3>A packed week deserves gentler pacing.</h3>
        <p>{signal.reasons.join(" ")} Try a short reset, or let Planova lighten what’s left — you’ll see a preview first.</p>
      </div>
      <SupportButtons run={run} />
    </Card>
  );
}
