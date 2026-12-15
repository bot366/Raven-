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
type Page = "dashboard" | "transfers" | "security" | "settings" | "admin";
type Theme = "light" | "dark" | "system";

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

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className="brand-lockup"><div className="brand-mark">R</div>{!compact && <div><strong>RAVEN</strong><span>WORKS</span></div>}</div>;
}

function DashboardHome({ user, onNavigate }: { user: User; onNavigate: (page: Page) => void }) {
  const [summary, setSummary] = useState<{ sent: any[]; received: any[]; usage: { committedBytes: number; reservedBytes: number }; unread: number }>({
    sent: [], received: [], usage: { committedBytes: 0, reservedBytes: 0 }, unread: 0
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const [sent, received, usage, notifications] = await Promise.all([
      request("/api/v1/transfers"), request("/api/v1/inbox"),
      request("/api/v1/storage/usage"), request("/api/v1/notifications")
    ]);
    setSummary({
      sent: sent.transfers || [], received: received.transfers || [], usage,
      unread: (notifications.notifications || []).filter((item: any) => !item.read_at).length
    });
  }, []);
  useEffect(() => {
    refresh().catch((failure: Error) => setError(failure.message)).finally(() => setLoading(false));
  }, [refresh]);
  const all = [...summary.sent, ...summary.received].sort((a: any, b: any) =>
    new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
  );
  const bytes = (value: number) => value < 1024 ? value + " B" : value < 1024 * 1024 ? (value / 1024).toFixed(1) + " KB" : value < 1024 * 1024 * 1024 ? (value / 1024 / 1024).toFixed(1) + " MB" : (value / 1024 / 1024 / 1024).toFixed(2) + " GB";
  const active = [...summary.sent, ...summary.received].filter((item: any) => ["uploading", "ready"].includes(item.state)).length;

  return <div className="dashboard-page">
    <section className="welcome-row">
      <div><p className="eyebrow">YOUR WORKSPACE</p><h1>Good to see you, {user.username}.</h1><p className="muted">Your files, transfers and activity — all in one place.</p></div>
      <button className="primary-button" onClick={() => onNavigate("transfers")}><span>＋</span> Send files</button>
    </section>
    <section className="quick-actions">
      <button className="quick-action-card" onClick={() => onNavigate("transfers")}><span className="action-icon send-icon">↗</span><span><b>Send files</b><small>Share with a Raven user or guest</small></span><span className="action-arrow">→</span></button>
      <button className="quick-action-card" onClick={() => onNavigate("transfers")}><span className="action-icon receive-icon">↓</span><span><b>Receive files</b><small>Find files sent to your account</small></span><span className="action-arrow">→</span></button>
    </section>
    <section className="stat-grid">
      <article className="stat-card"><span className="stat-icon">⇧</span><span className="stat-label">Sent transfers</span><strong>{loading ? "—" : summary.sent.length}</strong><small>All time</small></article>
      <article className="stat-card"><span className="stat-icon">⇩</span><span className="stat-label">Received files</span><strong>{loading ? "—" : summary.received.length}</strong><small>In your inbox</small></article>
      <article className="stat-card"><span className="stat-icon">◷</span><span className="stat-label">Active transfers</span><strong>{loading ? "—" : active}</strong><small>Uploading or available</small></article>
      <article className="stat-card"><span className="stat-icon">▤</span><span className="stat-label">Storage in use</span><strong>{loading ? "—" : bytes(summary.usage.committedBytes)}</strong><small>{bytes(summary.usage.reservedBytes)} reserved</small></article>
    </section>
    <section className="content-card recent-card">
      <div className="card-heading"><div><p className="eyebrow">RECENT ACTIVITY</p><h2>Recent transfers</h2></div><button className="text-button" onClick={() => onNavigate("transfers")}>View all <span>→</span></button></div>
      {error && <p className="error">{error}</p>}
      {loading ? <p className="muted">Loading your activity…</p> : all.length === 0 ? <div className="empty-state"><span>⇄</span><b>No transfers yet</b><p>Your sent and received files will show up here.</p><button className="secondary-button" onClick={() => onNavigate("transfers")}>Start your first transfer</button></div> :
        <div className="activity-list">{all.slice(0, 6).map((item: any) => <div className="activity-row" key={item.id}><span className="file-icon">▧</span><div className="activity-main"><b>{item.file_name}</b><small>{item.sender_username ? "From @" + item.sender_username : item.recipient_username ? "To @" + item.recipient_username : "File transfer"}</small></div><span className={"status-chip status-" + String(item.state).toLowerCase()}>{item.state}</span></div>)}</div>}
    </section>
    <div className="dashboard-footnote"><span className="secure-icon">◇</span><span><b>Your files stay private.</b> Raven encrypts files in your browser before they are uploaded.</span><button className="text-button" onClick={() => onNavigate("security")}>Security settings →</button></div>
  </div>;
}

function AuthScreen({ error, onSignIn }: { error: string; onSignIn: () => void }) {
  return <main className="auth-screen"><div className="auth-top"><Brand /></div><div className="auth-content">
    <div className="auth-art"><div className="art-orbit orbit-one"/><div className="art-orbit orbit-two"/><div className="art-core"><span>R</span></div><div className="art-caption"><span className="live-dot"/> PRIVATE BY DESIGN</div></div>
    <section className="auth-card"><p className="eyebrow">SECURE FILE TRANSFER, ANYWHERE</p><h1>Move files.<br/><em>Not your privacy.</em></h1><p className="muted">A simpler way to send and receive files across the world. Fast, resumable and encrypted in your browser.</p>
      <button className="google-button" onClick={onSignIn}><span className="google-g">G</span> Continue with Google <span className="button-arrow">→</span></button>
      <div className="auth-points"><span>◇ End-to-end encrypted</span><span>↻ Resumable transfers</span><span>↗ Guest sharing</span></div>
      {error && <p className="error">{error}</p>}
      <p className="auth-fineprint">Google confirms your Raven account. Your file encryption is separate, so Google never receives your file keys.</p>
    </section>
  </div><footer className="auth-footer">RAVEN WORKS <span>·</span> FILE TRANSFER, REIMAGINED</footer></main>;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [privateBundle, setPrivateBundle] = useState<PrivateBundle | null>(null);
  const [page, setPage] = useState<Page>("dashboard");
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = window.localStorage.getItem("raven-theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const handleEncryptionUnlock = useCallback((bundle: PrivateBundle | null) => setPrivateBundle(bundle), []);

  useEffect(() => {
    request("/api/v1/auth/me").then(data => setUser(data.user)).catch(() => {
      const reason = new URLSearchParams(location.search).get("auth_error");
      if (reason === "google_cancelled") setError("Google sign-in was cancelled. You can try again.");
      else if (reason === "google_account_conflict") setError("That Google account conflicts with an existing Raven account. Contact support.");
      else if (reason === "account_unavailable") setError("This Raven account is currently unavailable.");
      else if (reason) setError("Google sign-in could not be completed. Please try again.");
    }).finally(() => setBusy(false));
  }, []);

  useEffect(() => {
    window.localStorage.setItem("raven-theme", theme);
    const resolved = theme === "system" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
    document.documentElement.dataset.theme = resolved;
  }, [theme]);

  function signIn() { setError(""); location.assign(API + "/api/v1/auth/google"); }

  async function chooseUsername(event: React.FormEvent) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      await request("/api/v1/profile/username", { username });
      const data = await request("/api/v1/auth/me");
      setUser(data.user); setNotice("Your Raven username is ready.");
    } catch (failure) { setError((failure as Error).message || "Could not save that username."); }
    finally { setSaving(false); }
  }

  async function logout() {
    try { await request("/api/v1/auth/logout", {}); }
    finally { setUser(null); setUsername(""); setPrivateBundle(null); setPage("dashboard"); setNotice("You have signed out."); }
  }

  if (location.pathname === "/guest") return <GuestDownload />;
  if (busy) return <main className="loading-screen"><Brand/><div className="loading-mark"/><p>Preparing your Raven workspace…</p></main>;
  if (!user) return <AuthScreen error={error} onSignIn={signIn}/>;

  if (!user.onboardingCompleted || !user.username) return <main className="onboarding-screen"><Brand/><section className="onboarding-card"><p className="eyebrow">ONE LAST STEP</p><h1>Choose your Raven username.</h1><p className="muted">This is how other people will find you on Raven. Your username must be unique.</p><form onSubmit={chooseUsername}><label>Raven username<input autoFocus autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} minLength={3} maxLength={24} pattern="[A-Za-z0-9][A-Za-z0-9_-]{1,22}[A-Za-z0-9]" placeholder="e.g. raven_user" required/></label><p className="hint">3–24 characters. Letters, numbers, underscores and hyphens.</p><button className="primary-button" disabled={saving}>{saving ? "Saving…" : "Continue →"}</button></form>{error && <p className="error">{error}</p>}<button className="text-button" onClick={logout}>Sign out</button></section></main>;

  const nav: { id: Page; label: string; icon: string }[] = [
    { id: "dashboard", label: "Dashboard", icon: "⌂" },
    { id: "transfers", label: "Transfers", icon: "⇄" },
    { id: "security", label: "Security", icon: "◇" },
    { id: "settings", label: "Settings", icon: "⚙" }
  ];
  const title: Record<Page, string> = { dashboard: "Dashboard", transfers: "Your transfers", security: "Security", settings: "Settings", admin: "Administration" };

  return <div className="app-frame">
    <aside className="app-sidebar">
      <div className="sidebar-brand"><Brand/></div>
      <div className="workspace-label">WORKSPACE</div>
      <nav className="side-nav" aria-label="Main navigation">{nav.map(item => <button key={item.id} className={page === item.id ? "nav-item active" : "nav-item"} onClick={() => { setPage(item.id); setError(""); }}><span className="nav-icon">{item.icon}</span><span>{item.label}</span>{item.id === "transfers" && <span className="nav-arrow">›</span>}</button>)}
        {(user.role === "super_admin" || user.role === "support_admin") && <button className={page === "admin" ? "nav-item active" : "nav-item"} onClick={() => setPage("admin")}><span className="nav-icon">▦</span><span>Administration</span></button>}
      </nav>
      <div className="sidebar-bottom"><div className="sidebar-secure"><span>◇</span><div><b>Protected by Raven</b><small>End-to-end encryption</small></div></div><button className="account-mini" onClick={() => setPage("settings")}><span className="avatar">{(user.username || "R").slice(0, 1).toUpperCase()}</span><span><b>@{user.username}</b><small>Personal account</small></span><span className="account-more">···</span></button></div>
    </aside>
    <main className="app-main">
      <header className="topbar"><div className="topbar-title"><span className="topbar-kicker">RAVEN WORKS</span><h1>{title[page]}</h1></div><div className="topbar-actions"><span className="connection-pill"><span className="live-dot"/> All systems ready</span><button className="topbar-avatar" onClick={() => setPage("settings")} aria-label="Open account settings">{(user.username || "R").slice(0, 1).toUpperCase()}</button></div></header>
      <div className="page-content">
        {page === "dashboard" && <DashboardHome user={user} onNavigate={setPage}/>}
        {page === "transfers" && <div className="transfer-page"><div className="page-intro"><div><p className="eyebrow">SEND AND RECEIVE</p><h2>Files on the move.</h2><p className="muted">Send to a Raven user or create a private guest link. Incoming files appear below.</p></div><span className="privacy-badge">◇ Encrypted in browser</span></div>{privateBundle ? <TransferDashboard privateBundle={privateBundle} userId={user.id}/> : <div className="unlock-prompt"><div className="unlock-icon">◇</div><div><b>Unlock your encryption identity to transfer files</b><p>Your private keys are only unlocked in this browser session.</p></div><button className="primary-button" onClick={() => setPage("security")}>Go to security →</button></div>}</div>}
        {page === "security" && <div className="settings-page"><div className="page-intro"><div><p className="eyebrow">ACCOUNT PROTECTION</p><h2>Your privacy comes first.</h2><p className="muted">Manage your encryption identity and recovery options.</p></div><span className="privacy-badge">◇ Private by design</span></div></div>}
        <div className={page === "security" ? "security-view" : "security-view hidden-view"}><EncryptionSetup userId={user.id} onUnlocked={handleEncryptionUnlock}/><div className="security-note"><b>How Raven protects your files</b><p>Files are encrypted in your browser before upload. The server stores encrypted chunks and cannot read the original file contents. Your encryption identity is separate from your Google sign-in.</p></div></div>
        {page === "settings" && <div className="settings-page"><div className="page-intro"><div><p className="eyebrow">PREFERENCES</p><h2>Make Raven yours.</h2><p className="muted">Manage your profile and how Raven looks on this device.</p></div></div><section className="content-card settings-card"><div className="settings-section"><div><h3>Profile</h3><p className="muted">Your Raven account details.</p></div><div className="settings-fields"><div className="setting-row"><span>Username</span><b>@{user.username}</b></div><div className="setting-row"><span>Google account</span><b>{user.email}</b></div><div className="setting-row"><span>Account type</span><b>{user.role === "super_admin" ? "Super Administrator" : user.role === "support_admin" ? "Support Administrator" : "Standard account"}</b></div></div></div><div className="settings-section"><div><h3>Appearance</h3><p className="muted">Choose how Raven looks on this device.</p></div><div className="theme-options">{(["light", "dark", "system"] as Theme[]).map(value => <button key={value} className={theme === value ? "theme-option selected" : "theme-option"} onClick={() => setTheme(value)}><span className={"theme-preview theme-" + value}>{value === "light" ? "☼" : value === "dark" ? "☾" : "◐"}</span><b>{value[0].toUpperCase() + value.slice(1)}</b>{theme === value && <span className="theme-check">✓</span>}</button>)}</div></div><div className="settings-section signout-section"><div><h3>Sign out</h3><p className="muted">End your current Raven session on this device.</p></div><button className="danger-button" onClick={logout}>Sign out</button></div></section><p className="hint">More profile and device-management options will be added as their secure account controls become available.</p></div>}
        {page === "admin" && (user.role === "super_admin" || user.role === "support_admin") && <AdminDashboard role={user.role}/>}
        {notice && <p className="notice">{notice}</p>}
      </div>
      <footer className="app-footer"><span>RAVEN WORKS</span><span>Secure file transfer, anywhere.</span><span>Version 1 · Preview</span></footer>
    </main>
  </div>;
}
