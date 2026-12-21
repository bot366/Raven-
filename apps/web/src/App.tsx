import EncryptionSetup from "./EncryptionSetup";
import TransferDashboard from "./TransferDashboard";
import AdminDashboard from "./AdminDashboard";
import SettingsPage from "./SettingsPage";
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
  const completed = [...summary.sent, ...summary.received].filter((item: any) => ["completed", "downloaded"].includes(String(item.state).toLowerCase())).length;
  const used = summary.usage.committedBytes || 0;
  const reserved = summary.usage.reservedBytes || 0;
  const storageTotal = used + reserved;
  const storagePercent = storageTotal ? Math.min(100, Math.round(used / storageTotal * 100)) : 0;
  const greeting = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 18 ? "Good afternoon" : "Good evening";
  return <div className="dashboard-page raven-dashboard">
    <section className="dashboard-hero">
      <div className="dashboard-hero-copy">
        <span className="dashboard-overline"><span className="live-dot"/> YOUR PRIVATE WORKSPACE</span>
        <h2>{greeting}, {user.username || "there"}.</h2>
        <p>Everything you send, receive and keep with Raven — in one place.</p>
        <div className="dashboard-hero-actions">
          <button className="dashboard-hero-primary" onClick={() => onNavigate("transfers")}><span>↗</span> Send a file</button>
          <button className="dashboard-hero-secondary" onClick={() => onNavigate("transfers")}><span>↓</span> Open inbox</button>
        </div>
      </div>
      <div className="dashboard-hero-art" aria-hidden="true"><div className="hero-orbit hero-orbit-a"/><div className="hero-orbit hero-orbit-b"/><div className="hero-raven-mark">R</div><span className="hero-art-caption">RAVEN / WORKS</span></div>
    </section>
    {error && <p className="error dashboard-error">{error}</p>}
    <section className="dashboard-stat-grid" aria-label="Transfer overview">
      <article className="dashboard-stat"><div className="dashboard-stat-top"><span className="dashboard-stat-icon blue">↗</span><span className="dashboard-stat-caption">ALL TIME</span></div><strong>{loading ? "—" : summary.sent.length}</strong><b>Sent transfers</b><small>Files you've shared</small></article>
      <article className="dashboard-stat"><div className="dashboard-stat-top"><span className="dashboard-stat-icon violet">↓</span><span className="dashboard-stat-caption">INBOX</span></div><strong>{loading ? "—" : summary.received.length}</strong><b>Received files</b><small>Delivered to your account</small></article>
      <article className="dashboard-stat"><div className="dashboard-stat-top"><span className="dashboard-stat-icon amber">◷</span><span className="dashboard-stat-caption">LIVE</span></div><strong>{loading ? "—" : active}</strong><b>Active transfers</b><small>Uploading or available</small></article>
      <article className="dashboard-stat"><div className="dashboard-stat-top"><span className="dashboard-stat-icon green">✓</span><span className="dashboard-stat-caption">ALL TIME</span></div><strong>{loading ? "—" : completed}</strong><b>Completed</b><small>Successfully delivered</small></article>
    </section>
    <section className="dashboard-main-grid">
      <div className="dashboard-activity-panel">
        <div className="dashboard-section-heading"><div><span className="dashboard-overline">YOUR FILE MOVEMENT</span><h3>Recent transfers</h3><p>Keep track of what is moving through Raven.</p></div><button className="dashboard-link" onClick={() => onNavigate("transfers")}>All transfers <span>→</span></button></div>
        {loading ? <div className="dashboard-loading"><span className="loading-mark"/>Loading your transfers…</div> : all.length === 0 ? <div className="dashboard-empty"><span className="dashboard-empty-icon">⇄</span><b>Your transfer activity starts here</b><p>Send a file to another Raven user or create a guest link to share with anyone.</p><button className="dashboard-hero-primary" onClick={() => onNavigate("transfers")}>Start a transfer <span>→</span></button></div> :
          <div className="dashboard-transfer-list">{all.slice(0, 7).map((item: any, index: number) => <div className="dashboard-transfer-item" key={item.id}><span className={"dashboard-file-icon file-tone-" + (index % 4)}>▤</span><div className="dashboard-transfer-details"><b>{item.file_name || "Untitled file"}</b><small>{item.sender_username ? "From @" + item.sender_username : item.recipient_username ? "To @" + item.recipient_username : "Raven transfer"} · {item.created_at ? new Date(item.created_at).toLocaleDateString() : "Recently"}</small></div><span className={"dashboard-status status-" + String(item.state || "pending").toLowerCase()}>{item.state || "Pending"}</span></div>)}</div>}
      </div>
      <aside className="dashboard-side-column">
        <section className="dashboard-storage-card"><div className="dashboard-section-heading compact"><div><span className="dashboard-overline">CLOUD STORAGE</span><h3>Storage overview</h3></div><span className="dashboard-storage-icon">▤</span></div><strong className="dashboard-storage-number">{loading ? "—" : bytes(used)}</strong><p>Committed storage used</p><div className="dashboard-storage-track"><span style={{width: storagePercent + "%"}}/></div><div className="dashboard-storage-meta"><span>Used</span><b>{storagePercent}%</b></div><div className="dashboard-storage-meta"><span>Reserved for transfers</span><b>{loading ? "—" : bytes(reserved)}</b></div><button className="dashboard-link" onClick={() => onNavigate("settings")}>Storage settings <span>→</span></button></section>
        <section className="dashboard-security-card"><div className="dashboard-security-symbol">◇</div><div><span className="dashboard-overline">PRIVATE BY DESIGN</span><h3>Your files stay yours.</h3><p>Raven protects file contents before they leave your browser.</p><button className="dashboard-link" onClick={() => onNavigate("security")}>Review security <span>→</span></button></div></section>
        <section className="dashboard-shortcut-card"><div className="dashboard-shortcut-icon">♧</div><div><b>Account settings</b><p>Manage your profile and preferences.</p><button className="dashboard-link" onClick={() => onNavigate("settings")}>Open settings <span>→</span></button></div></section>
      </aside>
    </section>
    <div className="dashboard-bottom-note"><span>✦</span><p><b>Built for unreliable networks.</b> Raven keeps transfers resumable when your connection drops.</p><span className="dashboard-note-status"><i/> READY WHEN YOU ARE</span></div>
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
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

  return <div className={"app-frame" + (sidebarCollapsed ? " sidebar-collapsed" : "")}>
    <aside className="app-sidebar">
      <div className="sidebar-brand"><button className="brand-home" onClick={() => setPage("dashboard")} aria-label="Raven home"><Brand compact={sidebarCollapsed}/></button><button className="sidebar-collapse" onClick={() => setSidebarCollapsed(value => !value)} aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}>{sidebarCollapsed ? "›" : "‹"}</button></div>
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
        {page === "transfers" && <div className="transfer-page"><div className="page-intro"><div><p className="eyebrow">SEND AND RECEIVE</p><h2>Files on the move.</h2><p className="muted">Send to a Raven user or create a private guest link. Incoming files appear below.</p></div><span className="privacy-badge">◇ Encrypted in browser</span></div>{privateBundle ? <TransferDashboard privateBundle={privateBundle} userId={user.id}/> : <div className="unlock-prompt"><div className="unlock-icon">↻</div><div><b>Preparing your transfers…</b><p>Raven is preparing this browser automatically.</p></div></div>}</div>}
        {page === "security" && <div className="raven-security-page">
          <section className="security-hero"><div><span className="dashboard-overline">RAVEN SECURITY CENTRE</span><h2>Your privacy comes first.</h2><p>Understand how Raven protects your transfers and manage the security setup on this browser.</p></div><div className="security-hero-mark">◇</div></section>
          <section className="security-overview-grid">
            <article className="security-overview-card"><span className="security-overview-icon">▣</span><div><b>Browser-side protection</b><p>File encryption happens in your browser before encrypted chunks are sent to Raven storage.</p></div><span className="security-state">ENABLED BY DESIGN</span></article>
            <article className="security-overview-card"><span className="security-overview-icon">◎</span><div><b>Separate account identity</b><p>Your Google sign-in and your file-protection identity serve different purposes.</p></div><span className="security-state">SEPARATE</span></article>
          </section>
          <div className="security-setup-wrap"><div className="security-section-heading"><div><span className="dashboard-overline">THIS BROWSER</span><h3>Protection setup</h3><p>Raven handles the technical setup here. You don't need a separate encryption password.</p></div></div><EncryptionSetup userId={user.id} onUnlocked={handleEncryptionUnlock}/></div>
          <section className="security-info-grid"><article><span>01</span><div><b>Files are protected before upload</b><p>The server receives encrypted file data rather than the original file contents.</p></div></article><article><span>02</span><div><b>Transfer keys are recipient-specific</b><p>Raven uses recipient key information when preparing a transfer.</p></div></article><article><span>03</span><div><b>Device approvals are a separate feature</b><p>Full QR-based new-device approval and session management still need backend support. This page does not pretend those controls are active.</p></div></article></section>
        </div>}
        <div className={page === "security" ? "security-view hidden-view" : "security-view hidden-view"}></div>
        {page === "settings" && <SettingsPage user={user} theme={theme} onThemeChange={setTheme} onLogout={logout}/>}
        {page === "admin" && (user.role === "super_admin" || user.role === "support_admin") && <AdminDashboard role={user.role}/>}
        {notice && <p className="notice">{notice}</p>}
      </div>
      <footer className="app-footer"><span>RAVEN WORKS</span><span>Secure file transfer, anywhere.</span><span>Version 1 · Preview</span></footer>
    </main>
  </div>;
}
