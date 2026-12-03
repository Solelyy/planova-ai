import { useRosterInsights, YEAR_NOT_SET } from "../services/store";
import Badge from "./Badge";
import Card from "./Card";
import Icon from "./Icon";

export interface RosterFilter {
  year?: string;
  sectionId?: string;
  pending?: boolean;
}

const short = (year: string) => (year === YEAR_NOT_SET ? "Not set" : year.replace(" Year", ""));

/** Professor Bento card: unique students, year-level mix, per-section counts, pending requests. */
export default function StudentsCard({ onOpen }: { onOpen: (filter: RosterFilter) => void }) {
  const r = useRosterInsights();
  const inBoth = r.students.filter((x) => x.sectionIds.length > 1).length;
  const years = r.byYear.filter((y) => y.year !== YEAR_NOT_SET || y.count > 0);
  const max = Math.max(1, ...years.map((y) => y.count));

  return (
    <Card className="students-card">
      <div className="card-heading">
        <div><span className="kicker">Across {r.perSection.length} section{r.perSection.length === 1 ? "" : "s"}</span><h3>My students</h3></div>
        {r.pending > 0 && <button className="pending-chip" onClick={() => onOpen({ pending: true })}><Badge tone="amber">{r.pending} pending</Badge></button>}
      </div>

      {r.perSection.length === 0 ? (
        <p className="empty-note">Create a section in My Sections to see your students here.</p>
      ) : (
        <>
          <div className="students-total">
            <strong>{r.total}</strong>
            <span>unique student{r.total === 1 ? "" : "s"}{inBoth ? <small>{inBoth} in more than one section · counted once</small> : null}</span>
          </div>

          <span className="students-label">By year level</span>
          <div className="year-bars">
            {years.map((y) => (
              <button key={y.year} onClick={() => onOpen({ year: y.year })} disabled={!y.count} title={`${y.count} ${y.year === YEAR_NOT_SET ? "with year not set" : y.year.toLowerCase()} student${y.count === 1 ? "" : "s"}`}>
                <i style={{ height: `${Math.max(6, (y.count / max) * 100)}%` }} className={y.year === YEAR_NOT_SET ? "unset" : ""} />
                <b>{y.count}</b>
                <span>{short(y.year)}</span>
              </button>
            ))}
          </div>

          <span className="students-label">By section</span>
          <div className="section-counts">
            {r.perSection.map((x) => (
              <button key={x.id} onClick={() => onOpen({ sectionId: x.id })}>
                <span><strong>{x.name}</strong><small>{x.subject}</small></span>
                <b>{x.accepted}</b>
                {x.pending > 0 && <Badge tone="amber">+{x.pending}</Badge>}
                <Icon name="arrow" size={14} />
              </button>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}
