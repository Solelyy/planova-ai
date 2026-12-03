import { useEffect, useState, type ReactNode } from "react";
import type { User } from "../types";
import { initials, updateProfile, userDetail } from "../services/store";
import Badge from "../components/Badge";
import Button from "../components/Button";
import Card from "../components/Card";
import FormError from "../components/FormError";
import Icon from "../components/Icon";

type EditableKey = "name" | "program" | "yearLevel" | "section" | "department" | "handledSections" | "office" | "position";

const fieldsByRole: Record<User["role"], { key: EditableKey; label: string; placeholder?: string; options?: string[]; hint?: string }[]> = {
  Student: [
    { key: "program", label: "Program", placeholder: "e.g. BS Information Technology" },
    { key: "yearLevel", label: "Year level", options: ["1st Year", "2nd Year", "3rd Year", "4th Year", "5th Year"] },
    { key: "section", label: "Section", placeholder: "e.g. BSIT 3A", hint: "Shown to professors when you join a class." },
  ],
  Professor: [
    { key: "department", label: "Department", placeholder: "e.g. College of Computer Studies" },
    { key: "handledSections", label: "Handled sections", placeholder: "e.g. BSIT 3A, BSCS 2B", hint: "For your profile only — manage rosters in My Sections." },
  ],
  Guidance: [
    { key: "office", label: "Office", placeholder: "e.g. QCU Guidance Office" },
    { key: "position", label: "Position", placeholder: "e.g. Guidance Counselor" },
  ],
};

const roleNote: Record<User["role"], string> = {
  Student: "Role set when your account was created.",
  Professor: "Role set when your account was created.",
  Guidance: "Provisioned by QCU.",
};

const pick = (user: User) => {
  const values = { name: user.name } as Record<EditableKey, string>;
  fieldsByRole[user.role].forEach((f) => (values[f.key] = user[f.key] ?? ""));
  return values;
};

/** Keep an unknown saved value selectable, and offer a placeholder when nothing is set. */
const withCurrent = (options: string[], current: string) =>
  !current ? [{ value: "", label: "Select…" }, ...options.map((o) => ({ value: o, label: o }))] : (options.includes(current) ? options : [current, ...options]).map((o) => ({ value: o, label: o }));

/** Profile form field: label (mb-2) → control → optional helper (mt-1.5). Read-only fields get a gray fill + lock. */
function ProfileField({ id, label, hint, readOnly, children }: { id: string; label: string; hint?: string; readOnly?: boolean; children: ReactNode }) {
  return (
    <div className={`profile-field ${readOnly ? "is-readonly" : ""}`}>
      <label htmlFor={id} className="mb-2 block">{label}</label>
      <div className="profile-control">
        {children}
        {readOnly && <span className="profile-lock" aria-hidden="true"><Icon name="lock" size={15} /></span>}
      </div>
      {hint && <small className="mt-1.5 block">{hint}</small>}
    </div>
  );
}

export default function Profile({ user }: { user: User }) {
  const [form, setForm] = useState(() => pick(user));
  const [toast, setToast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setForm(pick(user)), [user.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(false), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const original = pick(user);
  const dirty = (Object.keys(form) as EditableKey[]).some((k) => form[k] !== original[k]);
  const set = (key: EditableKey) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const save = () => {
    if (!dirty) return;
    if (!form.name.trim()) return setError("Your name can't be empty.");
    setError(null);
    const trimmed = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]));
    updateProfile(trimmed);
    setForm(trimmed as Record<EditableKey, string>);
    setToast(true);
  };

  const tone = user.role === "Guidance" ? "purple" : user.role === "Professor" ? "amber" : "blue";

  return (
    <div className="page-stack narrow-page">
      <div className="welcome-row"><div><h2>Your profile</h2><p>Keep your university details up to date.</p></div></div>
      <Card className="profile-card w-full max-w-4xl">
        <div className="profile-hero">
          <div className="avatar huge">{initials(form.name || user.name)}</div>
          <div className="min-w-0">
            <h3>{form.name || user.name}</h3>
            <p>{userDetail(user)}</p>
            <Badge tone={tone}>{user.role}</Badge>
            <small className="profile-role-note">{roleNote[user.role]}</small>
          </div>
        </div>

        <form className="p-6 md:p-8" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
            <ProfileField id="profile-name" label="Full name">
              <input id="profile-name" value={form.name} onChange={(e) => set("name")(e.target.value)} required autoComplete="name" />
            </ProfileField>
            <ProfileField id="profile-email" label={user.provider === "google" ? "Google email" : "QCU email"} hint="Managed by your account — can’t be changed here." readOnly>
              <input id="profile-email" value={user.email} readOnly aria-readonly="true" tabIndex={-1} />
            </ProfileField>
            {fieldsByRole[user.role].map((f) => (
              <ProfileField key={f.key} id={`profile-${f.key}`} label={f.label} hint={f.hint}>
                {f.options ? (
                  <select id={`profile-${f.key}`} value={form[f.key]} onChange={(e) => set(f.key)(e.target.value)}>
                    {withCurrent(f.options, form[f.key]).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ) : (
                  <input id={`profile-${f.key}`} placeholder={f.placeholder} value={form[f.key]} onChange={(e) => set(f.key)(e.target.value)} />
                )}
              </ProfileField>
            ))}
          </div>

          <FormError message={error} />

          <div className="profile-footer mt-8 flex flex-col-reverse gap-3 border-t pt-5 md:flex-row md:items-center md:justify-end">
            {dirty && <span className="profile-unsaved mr-auto hidden md:inline">Unsaved changes</span>}
            {dirty && <Button variant="ghost" className="w-full md:w-auto" onClick={() => { setForm(original); setError(null); }}>Discard</Button>}
            <Button type="submit" icon="check" className="profile-save w-full md:w-auto" disabled={!dirty}>Save changes</Button>
          </div>
        </form>
      </Card>

      {toast && (
        <div className="save-toast" role="status">
          <Icon name="check" size={16} /> Profile saved
        </div>
      )}
    </div>
  );
}
