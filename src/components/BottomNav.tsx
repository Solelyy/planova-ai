import { useState } from "react";
import type { Page, Role } from "../types";
import { roleNav } from "../routes";
import Icon, { type IconName } from "./Icon";

const main: Record<Role, { page: Page; label: string; icon: IconName }[]> = {
  Student: [{ page: "Dashboard", label: "Dashboard", icon: "grid" }, { page: "Calendar", label: "Calendar", icon: "calendar" }, { page: "Focus Studio", label: "Focus", icon: "timer" }, { page: "Wellness", label: "Wellness", icon: "heart" }],
  Professor: [{ page: "Dashboard", label: "Dashboard", icon: "grid" }, { page: "Calendar", label: "Calendar", icon: "calendar" }, { page: "Focus Studio", label: "Focus", icon: "timer" }, { page: "My Sections", label: "Sections", icon: "users" }],
  Guidance: [{ page: "Follow-up Requests", label: "Requests", icon: "heart" }, { page: "Profile", label: "Profile", icon: "user" }, { page: "Settings", label: "Settings", icon: "settings" }],
};

export default function BottomNav({ role, page, setPage }: { role: Role; page: Page; setPage: (p: Page) => void }) {
  const [more, setMore] = useState(false);
  const extras = roleNav[role].filter((x) => !main[role].some((y) => y.page === x.page));
  return (
    <>
      {more && (
        <div className="more-sheet">
          <div><span>More</span><button onClick={() => setMore(false)}>×</button></div>
          {extras.map((x) => (
            <button onClick={() => { setPage(x.page); setMore(false); }} key={x.page}>
              <Icon name={x.icon} /><span>{x.page}</span><Icon name="arrow" />
            </button>
          ))}
        </div>
      )}
      <nav className="bottom-nav">
        {main[role].map((x) => (
          <button className={page === x.page ? "active" : ""} onClick={() => setPage(x.page)} key={x.page}>
            <Icon name={x.icon} /><span>{x.label}</span>
          </button>
        ))}
        {extras.length > 0 && (
          <button className={more || extras.some((x) => x.page === page) ? "active" : ""} onClick={() => setMore(!more)}>
            <Icon name="more" /><span>More</span>
          </button>
        )}
      </nav>
    </>
  );
}
