import type { Page, User } from "../types";
import { roleNav } from "../routes";
import { initials, userDetail } from "../services/store";
import Icon from "./Icon";
import Logo from "./Logo";

export default function Sidebar({ user, page, setPage, logout }: { user: User; page: Page; setPage: (p: Page) => void; logout: () => void }) {
  return (
    <aside className="sidebar">
      <Logo />
      <div className="role-card">
        <div className="avatar">{initials(user.name)}</div>
        <div>
          <strong>{user.name}</strong>
          <span>{userDetail(user)}</span>
        </div>
      </div>
      <nav>
        {roleNav[user.role].map((item) => (
          <button key={item.page} onClick={() => setPage(item.page)} className={page === item.page ? "active" : ""}>
            <Icon name={item.icon} />
            <span>{item.page}</span>
            {page === item.page && <i />}
          </button>
        ))}
      </nav>
      <div className="sidebar-tip">
        <Icon name="sparkles" />
        <strong>Plan with balance</strong>
        <span>Small breaks lead to better focus.</span>
      </div>
      <button className="logout" onClick={logout}>
        <Icon name="logout" />
        <span>Log out</span>
      </button>
    </aside>
  );
}
