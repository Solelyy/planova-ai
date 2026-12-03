import { useState } from "react";
import type { Role } from "../types";
import { cancelPendingGoogle, completeGoogleProfile, googleSignIn, login, loginDemo, signup, type PendingGoogle } from "../services/store";
import { CLOUD } from "../services/firebaseConfig";
import { cloudCompleteProfile, cloudDemo, cloudGoogle, cloudLogin, cloudLogout, cloudSignup } from "../services/cloud";
import Badge from "../components/Badge";
import Button from "../components/Button";
import Card from "../components/Card";
import Field from "../components/Field";
import FormError from "../components/FormError";
import Icon from "../components/Icon";
import Logo from "../components/Logo";

type View = "login" | "signup" | "google" | "complete";

const programLabels = (role: Role) =>
  role === "Professor"
    ? { program: "Department", programPh: "e.g. College of Computer Studies", section: "Handled sections", sectionPh: "e.g. BSIT 3A, BSCS 2B" }
    : { program: "Program", programPh: "e.g. BS Information Technology", section: "Section", sectionPh: "e.g. BSIT 3A" };

export default function Auth({ pendingGoogle }: { pendingGoogle: PendingGoogle | null }) {
  const [view, setView] = useState<View>(pendingGoogle ? "complete" : "login");
  const [error, setError] = useState<string | null>(null);
  const [googleFrom, setGoogleFrom] = useState<"login" | "signup">("login");

  const [loginForm, setLoginForm] = useState({ email: "", password: "" });
  const [signupForm, setSignupForm] = useState({ name: "", email: "", password: "", role: "Student" as Role, program: "", section: "" });
  const [googleForm, setGoogleForm] = useState({ email: "", name: "" });
  const [profileForm, setProfileForm] = useState({ name: pendingGoogle?.name ?? "", role: "Student" as Role, program: "", section: "" });

  const [busy, setBusy] = useState(false);
  const go = (next: View) => { setError(null); setView(next); };

  /** Cloud calls are async; local ones return immediately. Either way, show errors inline. */
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string }) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (!r.ok) setError(r.error ?? "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  // Cloud mode: real Google popup. Local mode: the simulated Google screen.
  const openGoogle = (from: "login" | "signup") => {
    if (!CLOUD) { setGoogleFrom(from); go("google"); return; }
    run(async () => {
      const r = await cloudGoogle();
      return r.status === "error" ? { ok: false, error: r.error } : { ok: true };
    });
  };

  const submitLogin = () => run(() => (CLOUD ? cloudLogin(loginForm.email, loginForm.password) : login(loginForm.email, loginForm.password)));
  const submitSignup = () => run(() => (CLOUD ? cloudSignup(signupForm) : signup(signupForm)));
  const demo = (role: Role) => run(() => (CLOUD ? cloudDemo(role) : (loginDemo(role), { ok: true })));
  const submitGoogle = () => {
    const r = googleSignIn(googleForm.email, googleForm.name);
    if (r.status === "error") return setError(r.error);
    if (r.status === "needs-profile") {
      setProfileForm((p) => ({ ...p, name: googleForm.name || p.name }));
      go("complete");
    }
  };
  const submitProfile = () => run(() => (CLOUD ? cloudCompleteProfile(profileForm) : completeGoogleProfile(profileForm)));

  const signupLabels = programLabels(signupForm.role);
  const profileLabels = programLabels(profileForm.role);

  return (
    <main className="auth-shell">
      <div className="auth-art">
        <div className="auth-orb orb-one" /><div className="auth-orb orb-two" />
        <div className="auth-brand">
          <Logo />
          <h1>Plan smarter.<br />Rest better.</h1>
          <p>Your intelligent academic companion, designed for the QCU community.</p>
          <div className="mini-week">
            <div><span>MON</span><i className="blue" /><i className="green" /></div>
            <div><span>TUE</span><i className="amber" /></div>
            <div><span>WED</span><i className="purple" /><i className="blue" /></div>
            <div><span>THU</span><i className="green" /></div>
            <div><span>FRI</span><i className="blue" /><i className="amber" /></div>
          </div>
          <small>CCS Summit Hackathon · Team 401</small>
        </div>
      </div>
      <div className="auth-form-wrap">
        <Card className="auth-card">
          <div className="mobile-logo"><Logo /></div>

          {view === "login" && (
            <form onSubmit={(e) => { e.preventDefault(); submitLogin(); }}>
              <div className="auth-title"><Badge tone="blue">Welcome back</Badge><h2>Log in to Planova</h2><p>Use your QCU account to continue.</p></div>
              <div className="form-stack">
                <Field label="QCU email" type="email" placeholder="name@qcu.edu.ph" autoComplete="email" value={loginForm.email} onChange={(email) => setLoginForm((f) => ({ ...f, email }))} required />
                <Field label="Password" type="password" placeholder="Enter your password" autoComplete="current-password" value={loginForm.password} onChange={(password) => setLoginForm((f) => ({ ...f, password }))} required />
              </div>
              <FormError message={error} />
              <Button type="submit" className="full" disabled={busy}>Log in <Icon name="arrow" size={16} /></Button>
              <div className="divider"><span>or</span></div>
              <Button variant="secondary" className="full" onClick={() => openGoogle("login")}><span className="google-g">G</span> Continue with Google</Button>
              <p className="auth-switch">New to Planova? <button type="button" onClick={() => go("signup")}>Sign up</button></p>
              <div className="demo-box">
                <span>Demo accounts (hackathon)</span>
                <div>{(["Student", "Professor", "Guidance"] as Role[]).map((role) => <button type="button" key={role} disabled={busy} onClick={() => demo(role)}>{role}</button>)}</div>
              </div>
            </form>
          )}

          {view === "signup" && (
            <form onSubmit={(e) => { e.preventDefault(); submitSignup(); }}>
              <button type="button" className="back-link" onClick={() => go("login")}>← Back to login</button>
              <div className="auth-title"><Badge tone="green">Create account</Badge><h2>Join Planova</h2><p>Build a healthier academic rhythm.</p></div>
              <div className="role-picker" role="radiogroup" aria-label="I am a">
                {(["Student", "Professor"] as Role[]).map((role) => (
                  <button type="button" role="radio" aria-checked={signupForm.role === role} key={role} className={signupForm.role === role ? "active" : ""} onClick={() => setSignupForm((f) => ({ ...f, role }))}>
                    <Icon name={role === "Student" ? "book" : "users"} size={16} /> {role}
                  </button>
                ))}
              </div>
              <div className="form-grid">
                <Field label="Full name" placeholder="Your full name" autoComplete="name" value={signupForm.name} onChange={(name) => setSignupForm((f) => ({ ...f, name }))} required />
                <Field label="QCU email" type="email" placeholder="name@qcu.edu.ph" autoComplete="email" value={signupForm.email} onChange={(email) => setSignupForm((f) => ({ ...f, email }))} required />
                <Field label="Password" type="password" placeholder="At least 8 characters" autoComplete="new-password" value={signupForm.password} onChange={(password) => setSignupForm((f) => ({ ...f, password }))} required />
                <Field label={signupLabels.program} placeholder={signupLabels.programPh} value={signupForm.program} onChange={(program) => setSignupForm((f) => ({ ...f, program }))} />
                <Field label={signupLabels.section} placeholder={signupLabels.sectionPh} value={signupForm.section} onChange={(section) => setSignupForm((f) => ({ ...f, section }))} />
              </div>
              <FormError message={error} />
              <Button type="submit" className="full" disabled={busy}>Create account</Button>
              <div className="divider"><span>or</span></div>
              <Button variant="secondary" className="full" onClick={() => openGoogle("signup")}><span className="google-g">G</span> Continue with Google</Button>
              <div className="notice"><Icon name="user" size={18} /><span>QCU Guidance accounts are provided by the university and cannot be created here.</span></div>
            </form>
          )}

          {view === "google" && (
            <form onSubmit={(e) => { e.preventDefault(); submitGoogle(); }}>
              <button type="button" className="back-link" onClick={() => go(googleFrom)}>← Back</button>
              <div className="auth-title"><Badge tone="blue"><span className="google-g">G</span> Google</Badge><h2>Continue with Google</h2><p>Existing accounts open their own dashboard. New accounts finish a short profile.</p></div>
              <div className="form-stack">
                <Field label="Google email" type="email" placeholder="name@qcu.edu.ph" autoComplete="email" value={googleForm.email} onChange={(email) => setGoogleForm((f) => ({ ...f, email }))} required />
                <Field label="Display name" placeholder="As shown on your Google account" autoComplete="name" value={googleForm.name} onChange={(name) => setGoogleForm((f) => ({ ...f, name }))} />
              </div>
              <FormError message={error} />
              <Button type="submit" className="full" disabled={busy}>Continue <Icon name="arrow" size={16} /></Button>
              <div className="notice"><Icon name="sparkles" size={18} /><span>Demo mode: Google sign-in is simulated on this device until Firebase is configured.</span></div>
            </form>
          )}

          {view === "complete" && (
            <form onSubmit={(e) => { e.preventDefault(); submitProfile(); }}>
              <div className="auth-title"><Badge tone="purple">One last step</Badge><h2>Complete your profile</h2><p>Help us personalize your Planova experience.</p></div>
              <div className="role-picker" role="radiogroup" aria-label="I am a">
                {(["Student", "Professor"] as Role[]).map((role) => (
                  <button type="button" role="radio" aria-checked={profileForm.role === role} key={role} className={profileForm.role === role ? "active" : ""} onClick={() => setProfileForm((f) => ({ ...f, role }))}>
                    <Icon name={role === "Student" ? "book" : "users"} size={16} /> {role}
                  </button>
                ))}
              </div>
              <div className="form-stack">
                <Field label="Google account" value={pendingGoogle?.email ?? googleForm.email} readOnly />
                <Field label="Full name" placeholder="Your full name" value={profileForm.name} onChange={(name) => setProfileForm((f) => ({ ...f, name }))} required />
                <Field label={profileLabels.program} placeholder={profileLabels.programPh} value={profileForm.program} onChange={(program) => setProfileForm((f) => ({ ...f, program }))} />
                <Field label={profileLabels.section} placeholder={profileLabels.sectionPh} value={profileForm.section} onChange={(section) => setProfileForm((f) => ({ ...f, section }))} />
              </div>
              <FormError message={error} />
              <Button type="submit" className="full" disabled={busy}>Complete profile</Button>
              <p className="auth-switch">Not you? <button type="button" onClick={() => { if (CLOUD) void cloudLogout(); else cancelPendingGoogle(); go("login"); }}>Use another account</button></p>
            </form>
          )}
        </Card>
      </div>
    </main>
  );
}
