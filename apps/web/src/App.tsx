import EncryptionSetup from "./EncryptionSetup";
import TransferDashboard from "./TransferDashboard";
import AdminDashboard from "./AdminDashboard";
import GuestDownload from "./GuestDownload";
import type { PrivateBundle } from "./crypto";
import { useCallback, useEffect, useState } from "react";

const API = (import.meta as any).env.VITE_API_BASE_URL ?? ((import.meta as any).env.DEV ? "http://localhost:4000" : "");

type User = {
  id: string;
  email: string;
  username: string | null;
  role: string;
  planId: string;
  onboardingCompleted: boolean;
};

async function request(path: string, body?: unknown) {
  const response = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({ message: "Unexpected server response." }));
  if (!response.ok) {
    const error = new Error(data.message || "Request failed.");
    (error as any).code = data.error;
    throw error;
  }
  return data;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [privateBundle, setPrivateBundle] = useState<PrivateBundle | null>(null);
  const handleEncryptionUnlock = useCallback((bundle: PrivateBundle | null) => setPrivateBundle(bundle), []);

  useEffect(() => {
    request("/api/v1/auth/me")
      .then(data => setUser(data.user))
      .catch(() => {
        const reason = new URLSearchParams(location.search).get("auth_error");
        if (reason === "google_cancelled") setError("Google sign-in was cancelled. You can try again.");
        else if (reason === "google_account_conflict") setError("That Google account conflicts with an existing Raven account. Contact support.");
        else if (reason === "account_unavailable") setError("This Raven account is currently unavailable.");
        else if (reason) setError("Google sign-in could not be completed. Please try again.");
      })
      .finally(() => setBusy(false));
  }, []);

  function signIn() {
    setError("");
    location.assign(API + "/api/v1/auth/google");
  }

  async function chooseUsername(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await request("/api/v1/profile/username", { username });
      const data = await request("/api/v1/auth/me");
      setUser(data.user);
      setNotice("Your Raven username is ready.");
    } catch (failure) {
      setError((failure as Error).message || "Could not save that username.");
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    try {
      await request("/api/v1/auth/logout", {});
    } finally {
      setUser(null);
      setUsername("");
      setNotice("You have signed out.");
    }
  }

  if (location.pathname === "/guest") return <GuestDownload />;

  if (busy) {
    return <main className="shell"><header><div className="mark">R</div><div><strong>RAVEN WORKS</strong><span>Secure file transfer</span></div></header><section className="panel"><p className="muted">Checking your Raven session…</p></section></main>;
  }

  return (
    <main className="shell">
      <header>
        <div className="mark">R</div>
        <div><strong>RAVEN WORKS</strong><span>Secure file transfer</span></div>
      </header>
      <section className="panel">
        {user ? user.onboardingCompleted && user.username ? (
          <>
            <p className="eyebrow">RAVEN ACCOUNT</p>
            <h1>Welcome, {user.username}.</h1>
            <p className="muted">Your Raven account is connected.</p>
            <div className="details">
              <span>Username</span><b>@{user.username}</b>
              <span>Google email</span><b>{user.email}</b>
              <span>Account type</span><b>{user.role === "super_admin" ? "Super Administrator" : "Standard account"}</b>
              <span>Plan</span><b>{user.planId}</b>
            </div>
            <EncryptionSetup onUnlocked={handleEncryptionUnlock} />
            {privateBundle && <TransferDashboard privateBundle={privateBundle} userId={user.id} />}
            {(user.role === "super_admin" || user.role === "support_admin") && <AdminDashboard role={user.role} />}
            <div className="notice">Your account session is managed by Raven. Losing access to Google will not immediately end an existing Raven session.</div>
            <button className="secondary" onClick={logout}>Sign out</button>
          </>
        ) : (
          <>
            <p className="eyebrow">ONE LAST STEP</p>
            <h1>Choose your username.</h1>
            <p className="muted">This is how other people will identify you on Raven. Your username must be unique.</p>
            <form onSubmit={chooseUsername}>
              <label>
                Raven username
                <input
                  autoFocus
                  autoComplete="username"
                  value={username}
                  onChange={event => setUsername(event.target.value)}
                  minLength={3}
                  maxLength={24}
                  pattern="[A-Za-z0-9][A-Za-z0-9_-]{1,22}[A-Za-z0-9]"
                  placeholder="e.g. raven_user"
                  required
                />
              </label>
              <p className="hint">3–24 characters. Letters, numbers, underscores and hyphens. Must start and end with a letter or number.</p>
              <button disabled={saving}>{saving ? "Saving…" : "Continue"}</button>
            </form>
            <button className="link" onClick={logout}>Sign out</button>
          </>
        ) : (
          <>
            <p className="eyebrow">SECURE FILE TRANSFER, ANYWHERE</p>
            <h1>Move files without the hassle.</h1>
            <p className="muted">Create your Raven account with Google. Then choose a unique username. No invitation or separate Raven password required.</p>
            <button className="google-button" onClick={signIn}>
              <span className="google-g" aria-hidden="true">G</span>
              Continue with Google
            </button>
            <p className="hint">Raven uses Google to confirm your account. Your files will have a separate encryption system, so Google never receives your file keys.</p>
          </>
        )}
        {notice && <p className="notice">{notice}</p>}
        {error && <p className="error">{error}</p>}
      </section>
      <footer>Google signs you into Raven. Separate encryption keys will protect your files and will not be stored in your Google account.</footer>
    </main>
  );
}
