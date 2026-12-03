import type { ReactNode } from "react";

export type Tone = "blue" | "green" | "amber" | "red" | "purple" | "gray";

export default function Badge({ children, tone = "blue" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
