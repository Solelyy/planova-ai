import { forwardRef, useState } from "react";
import { initials, ROSTER_FILTER_KEY, useRosterInsights, YEAR_NOT_SET } from "../services/store";
import type { RosterFilter } from "./StudentsCard";
import Badge from "./Badge";
import Card from "./Card";

/** One-shot filter handed over from the Dashboard's "My students" card. */
export function takeRosterFilter(): RosterFilter | null {
  try {
    const raw = sessionStorage.getItem(ROSTER_FILTER_KEY);
    sessionStorage.removeItem(ROSTER_FILTER_KEY);
    return raw ? (JSON.parse(raw) as RosterFilter) : null;
  } catch {
    return null;
  }
}

/** All accepted students across the professor's sections, filterable by year level and section. Profile fields only. */
const RosterCard = forwardRef<HTMLElement, { initial: RosterFilter | null }>(function RosterCard({ initial }, ref) {
  const r = useRosterInsights();
  const [year, setYear] = useState(initial?.year ?? "All");
  const [sectionId, setSectionId] = useState(initial?.sectionId ?? "All");
  const sectionName = (id: string) => r.perSection.find((x) => x.id === id)?.name ?? "";
  const shown = r.students.filter((s) => (year === "All" || s.year === year) && (sectionId === "All" || s.sectionIds.includes(sectionId)));
  const years = r.byYear.filter((y) => y.year !== YEAR_NOT_SET || y.count > 0);

  return (
    <Card className="roster-card">
      <section ref={ref} className="roster-anchor" />
      <div className="card-heading">
        <div><span className="kicker">Accepted students · counted once across sections</span><h3>Roster</h3></div>
        <Badge tone="blue">{shown.length === r.total ? `${r.total} students` : `${shown.length} of ${r.total}`}</Badge>
      </div>
      <div className="roster-filters">
        <div className="chip-row" role="group" aria-label="Filter by year level">
          <button className={year === "All" ? "active" : ""} onClick={() => setYear("All")}>All years</button>
          {years.map((y) => <button key={y.year} className={year === y.year ? "active" : ""} onClick={() => setYear(y.year)}>{y.year} · {y.count}</button>)}
        </div>
        <div className="chip-row" role="group" aria-label="Filter by section">
          <button className={sectionId === "All" ? "active" : ""} onClick={() => setSectionId("All")}>All sections</button>
          {r.perSection.map((x) => <button key={x.id} className={sectionId === x.id ? "active" : ""} onClick={() => setSectionId(x.id)}>{x.name} · {x.accepted}</button>)}
        </div>
      </div>
      {shown.length === 0 && <p className="empty-note">{r.total ? "No students match these filters." : "No accepted students yet — share your invite links."}</p>}
      <div className="roster roster-list">
        {shown.map((s) => (
          <div key={s.id}>
            <span className="avatar small">{initials(s.name)}</span>
            <p><strong>{s.name}</strong><small>{[s.program, s.section].filter(Boolean).join(" · ") || "Profile not filled in"}</small></p>
            <Badge tone={s.year === YEAR_NOT_SET ? "gray" : "purple"}>{s.year}</Badge>
            <span className="roster-sections">{s.sectionIds.map((id) => <Badge key={id} tone="blue">{sectionName(id)}</Badge>)}</span>
          </div>
        ))}
      </div>
    </Card>
  );
});

export default RosterCard;
