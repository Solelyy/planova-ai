import type { IconName } from "./components/Icon";
import type { Page, Role } from "./types";

export const roleNav: Record<Role, { page: Page; icon: IconName }[]> = {
  Student: [
    { page: "Dashboard", icon: "grid" }, { page: "Calendar", icon: "calendar" }, { page: "Focus Studio", icon: "timer" },
    { page: "Wellness", icon: "heart" }, { page: "My Classes", icon: "book" }, { page: "Profile", icon: "user" }, { page: "Settings", icon: "settings" },
  ],
  Professor: [
    { page: "Dashboard", icon: "grid" }, { page: "Calendar", icon: "calendar" }, { page: "Focus Studio", icon: "timer" },
    { page: "Wellness", icon: "heart" }, { page: "My Sections", icon: "users" }, { page: "Profile", icon: "user" }, { page: "Settings", icon: "settings" },
  ],
  Guidance: [
    { page: "Follow-up Requests", icon: "heart" }, { page: "Profile", icon: "user" }, { page: "Settings", icon: "settings" },
  ],
};

export const firstPage = (role: Role): Page => roleNav[role][0].page;

export const canAccess = (role: Role, page: Page) => roleNav[role].some((item) => item.page === page);

const slugs: Record<Page, string> = {
  Dashboard: "dashboard",
  Calendar: "calendar",
  "Focus Studio": "focus",
  Wellness: "wellness",
  "My Classes": "classes",
  "My Sections": "sections",
  "Follow-up Requests": "follow-ups",
  Profile: "profile",
  Settings: "settings",
};

export const pageToHash = (page: Page) => `#/${slugs[page]}`;

export function hashToPage(hash: string): Page | null {
  const slug = hash.replace(/^#\/?/, "").split(/[?/]/)[0];
  const match = (Object.keys(slugs) as Page[]).find((p) => slugs[p] === slug);
  return match ?? null;
}
