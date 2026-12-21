import { useEffect, useMemo, useState } from "react";

type Theme = "light" | "dark" | "system";
type User = { id: string; email: string; username: string | null; role: string; planId: string };
type Section = "account" | "security" | "privacy" | "transfers" | "notifications" | "storage" | "appearance" | "devices";
const sections: { id: Section; title: string; description: string; icon: string }[] = [
  { id: "account", title: "Account", description: "Profile and sign-in", icon: "◉" },
  { id: "security", title: "Security", description: "Sign-in and account protection", icon: "◇" },
  { id: "privacy", title: "Privacy", description: "Your visibility and data", icon: "◈" },
  { id: "transfers", title: "Transfers", description: "Sharing and transfer defaults", icon: "⇄" },
  { id: "notifications", title: "Notifications", description: "In-app activity alerts", icon: "♧" },
  { id: "storage", title: "Storage & data", description: "Cloud and browser storage", icon: "▤" },
  { id: "appearance", title: "Appearance", description: "Theme and display", icon: "◐" },
  { id: "devices", title: "Devices", description: "Connected device access", icon: "▣" }
];
const API = (import.meta as any).env.VITE_API_BASE_URL ?? ((import.meta as any).env.DEV ? "http://localhost:4000" : "");
function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return (value / Math.pow(1024, index)).toFixed(index > 1 ? 2 : 1) + " " + units[index];
}
async function api(path: string, body?: unknown) {
  const response = await fetch(API + path, { method: body === undefined ? "GET" : "POST", credentials: "include", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Raven could not complete that request.");
  return data;
}

export default function SettingsPage({ user, theme, onThemeChange, onLogout }: {
  user: User; theme: Theme; onThemeChange: (theme: Theme) => void; onLogout: () => void;
}) {
  const [active, setActive] = useState<Section>("account");
  const [search, setSearch] = useState("");
  const [mobileDetail, setMobileDetail] = useState(false);
  const [editingUsername, setEditingUsername] = useState(false);
  const [username, setUsername] = useState(user.username || "");
  const [savingUsername, setSavingUsername] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [defaultRecipient, setDefaultRecipient] = useState<"registered" | "guest">(() => window.localStorage.getItem("raven-default-recipient") === "guest" ? "guest" : "registered");
  const [autoResume, setAutoResume] = useState(() => window.localStorage.getItem("raven-auto-resume") !== "false");
  const [transferAlerts, setTransferAlerts] = useState(() => window.localStorage.getItem("raven-transfer-alerts") !== "false");
  const [privacyDiscoverable, setPrivacyDiscoverable] = useState(() => window.localStorage.getItem("raven-discoverable") !== "false");
  const [usage, setUsage] = useState<{ committedBytes: number; reservedBytes: number } | null>(null);
  const [browserStorage, setBrowserStorage] = useState<{ usage?: number; quota?: number } | null>(null);
  const [storageError, setStorageError] = useState("");
  const [notifications, setNotifications] = useState<any[]>([]);
  const [notificationError, setNotificationError] = useState("");

  const filteredSections = useMemo(() => sections.filter(section => (section.title + " " + section.description).toLowerCase().includes(search.toLowerCase())), [search]);
  const selected = sections.find(section => section.id === active)!;

  useEffect(() => {
    if (active !== "storage") return;
    let alive = true;
    Promise.all([
      api("/api/v1/storage/usage"),
      navigator.storage?.estimate ? navigator.storage.estimate() : Promise.resolve({})
    ]).then(([cloud, local]) => {
      if (alive) { setUsage(cloud); setBrowserStorage(local); setStorageError(""); }
    }).catch(failure => { if (alive) setStorageError(failure instanceof Error ? failure.message : "Storage information is unavailable."); });
    return () => { alive = false; };
  }, [active]);

  useEffect(() => {
    if (active !== "notifications") return;
    let alive = true;
    api("/api/v1/notifications").then(data => { if (alive) setNotifications(data.notifications || []); })
      .catch(failure => { if (alive) setNotificationError(failure instanceof Error ? failure.message : "Notifications are unavailable."); });
    return () => { alive = false; };
  }, [active]);

  function chooseSection(id: Section) { setActive(id); setMobileDetail(true); setMessage(""); setError(""); }
  function saveLocal(key: string, value: boolean, setter: (value: boolean) => void) {
    setter(value); window.localStorage.setItem(key, String(value));
    setMessage("Preference saved on this device.");
  }
  async function saveUsername() {
    setSavingUsername(true); setError(""); setMessage("");
    try {
      await api("/api/v1/profile/username", { username });
      setEditingUsername(false); setMessage("Username updated. Refreshing your account…");
      window.location.reload();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update your username."); }
    finally { setSavingUsername(false); }
  }
  async function markRead(id: string) {
    try {
      await api("/api/v1/notifications/" + id + "/read", {});
      setNotifications(items => items.map(item => item.id === id ? { ...item, read_at: new Date().toISOString() } : item));
    } catch (failure) { setNotificationError(failure instanceof Error ? failure.message : "Could not mark this notification as read."); }
  }

  return <div className="settings-page settings-hub">
    <div className="page-intro"><div><p className="eyebrow">YOUR RAVEN WORKSPACE</p><h2>Settings</h2><p className="muted">Manage your account, privacy and how Raven works on your devices.</p></div></div>
    <div className="settings-search"><span>⌕</span><input aria-label="Search settings" placeholder="Search settings" value={search} onChange={event => setSearch(event.target.value)} /></div>
    <div className="settings-layout">
      <nav className={"settings-menu" + (mobileDetail ? " mobile-hidden" : "")} aria-label="Settings categories">
        {filteredSections.map(section => <button key={section.id} className={active === section.id ? "settings-menu-item active" : "settings-menu-item"} onClick={() => chooseSection(section.id)}>
          <span className="settings-menu-icon">{section.icon}</span><span className="settings-menu-copy"><b>{section.title}</b><small>{section.description}</small></span><span className="settings-menu-arrow">›</span>
        </button>)}
        {filteredSections.length === 0 && <p className="settings-empty">No settings match “{search}”.</p>}
      </nav>
      <section className={"settings-detail content-card" + (!mobileDetail ? " mobile-detail-hidden" : "")}>
        <div className="settings-detail-heading"><button className="settings-back" onClick={() => setMobileDetail(false)}>← All settings</button><div><p className="eyebrow">SETTINGS</p><h3>{selected.title}</h3><p className="muted">{selected.description}</p></div></div>
        {active === "account" && <div className="settings-detail-body">
          <div className="settings-profile"><span className="settings-profile-avatar">{(user.username || "R").slice(0, 1).toUpperCase()}</span><div><b>@{user.username}</b><small>Your Raven profile</small></div></div>
          <div className="settings-group"><h4>Profile information</h4>
            <div className="setting-row"><span>Raven username</span>{editingUsername ? <div className="inline-edit"><input value={username} onChange={event => setUsername(event.target.value)} minLength={3} maxLength={24} /><button className="primary-button compact" disabled={savingUsername || username.trim() === user.username} onClick={saveUsername}>{savingUsername ? "Saving…" : "Save"}</button><button className="secondary-button compact" onClick={() => { setEditingUsername(false); setUsername(user.username || ""); }}>Cancel</button></div> : <b>@{user.username} <button className="inline-edit-trigger" onClick={() => setEditingUsername(true)}>Edit</button></b>}</div>
            <div className="setting-row"><span>Google account</span><b>{user.email}</b></div>
            <div className="setting-row"><span>Account type</span><b>{user.role === "super_admin" ? "Super administrator" : user.role === "support_admin" ? "Support administrator" : "Standard account"}</b></div>
            <div className="setting-row"><span>Plan</span><b>{user.planId || "Free"}</b></div>
          </div>
          <div className="settings-group"><h4>Sign-in</h4><p className="muted">Your Google account is used to sign in to Raven.</p><button className="danger-button" onClick={onLogout}>Sign out of Raven</button></div>
        </div>}
        {active === "security" && <div className="settings-detail-body">
          <div className="settings-info-card"><span>◇</span><div><b>Account sign-in protection</b><p>Raven uses your Google sign-in and protected browser sessions. File protection runs automatically in the background.</p></div></div>
          <div className="settings-group"><h4>Available controls</h4><div className="setting-row"><span>Google sign-in</span><b className="setting-positive">Connected</b></div><div className="setting-row"><span>Session management</span><b>Not available in this build</b></div><div className="setting-row"><span>New-device QR approval</span><b>Not available in this build</b></div></div>
          <p className="hint">We will show device approval and session controls here when the account endpoints are ready. Raven will not display pretend device activity.</p>
        </div>}
        {active === "privacy" && <div className="settings-detail-body">
          <div className="settings-group"><h4>Profile discoverability</h4><p className="muted">Control whether other Raven users can find your profile by username. This preference is stored on this device until account-level privacy controls are available.</p><button className={"settings-toggle-row" + (privacyDiscoverable ? " enabled" : "")} onClick={() => saveLocal("raven-discoverable", !privacyDiscoverable, setPrivacyDiscoverable)}><span><b>Allow username discovery</b><small>{privacyDiscoverable ? "Enabled on this device" : "Disabled on this device"}</small></span><span className="toggle-pill"/></button></div>
          <div className="settings-group"><h4>File privacy</h4><div className="setting-row"><span>Server access to file contents</span><b className="setting-positive">Encrypted before upload</b></div><div className="setting-row"><span>Transfer history</span><b>Metadata only</b></div><div className="setting-row"><span>Guest links</span><b>Can be revoked</b></div></div>
        </div>}
        {active === "transfers" && <div className="settings-detail-body">
          <div className="settings-group"><h4>Default recipient</h4><p className="muted">Choose the sharing mode selected when you open Send Files.</p><div className="settings-choice-list">
            <button className={defaultRecipient === "registered" ? "settings-choice selected" : "settings-choice"} onClick={() => { setDefaultRecipient("registered"); window.localStorage.setItem("raven-default-recipient", "registered"); setMessage("Default recipient saved."); }}><span><b>Raven user</b><small>Send directly to another Raven account</small></span><span>{defaultRecipient === "registered" ? "●" : "○"}</span></button>
            <button className={defaultRecipient === "guest" ? "settings-choice selected" : "settings-choice"} onClick={() => { setDefaultRecipient("guest"); window.localStorage.setItem("raven-default-recipient", "guest"); setMessage("Default recipient saved."); }}><span><b>Guest link</b><small>Share with someone without a Raven account</small></span><span>{defaultRecipient === "guest" ? "●" : "○"}</span></button>
          </div></div>
          <div className="settings-group"><h4>Transfer behaviour</h4><button className={"settings-toggle-row" + (autoResume ? " enabled" : "")} onClick={() => saveLocal("raven-auto-resume", !autoResume, setAutoResume)}><span><b>Resume interrupted transfers</b><small>{autoResume ? "Enabled on this device" : "Disabled on this device"}</small></span><span className="toggle-pill"/></button><button className={"settings-toggle-row" + (transferAlerts ? " enabled" : "")} onClick={() => saveLocal("raven-transfer-alerts", !transferAlerts, setTransferAlerts)}><span><b>Transfer activity alerts</b><small>{transferAlerts ? "Enabled on this device" : "Disabled on this device"}</small></span><span className="toggle-pill"/></button></div>
          <div className="settings-group"><h4>V1 limits</h4><div className="setting-row"><span>Maximum file size</span><b>500 MB per file</b></div><div className="setting-row"><span>Upload recovery</span><b>Resumable</b></div><div className="setting-row"><span>Guest access</span><b>Revocable share link</b></div></div>
        </div>}
        {active === "notifications" && <div className="settings-detail-body">
          {notificationError && <p className="error">{notificationError}</p>}
          <div className="settings-info-card"><span>♧</span><div><b>In-app notifications only</b><p>Raven keeps activity updates inside your workspace. Email notifications are not used.</p></div></div>
          <div className="settings-group"><h4>Recent activity</h4>{notifications.length === 0 && !notificationError ? <p className="muted">No notifications yet.</p> : notifications.map(item => <div className="notification-setting-row" key={item.id}><div><b>{String(item.notification_type).replace(/_/g, " ")}</b><small>{new Date(item.created_at).toLocaleString()}</small></div>{item.read_at ? <span className="state-label">Read</span> : <button className="text-button" onClick={() => markRead(item.id)}>Mark read</button>}</div>)}</div>
        </div>}
        {active === "storage" && <div className="settings-detail-body">
          {storageError && <p className="error">{storageError}</p>}
          {!usage && !storageError && <p className="muted">Loading storage information…</p>}
          {usage && <><div className="settings-storage-total"><span>Cloud storage in use</span><b>{formatBytes(usage.committedBytes)}</b><div className="settings-storage-bar"><span style={{ width: usage.committedBytes + usage.reservedBytes > 0 ? Math.min(100, usage.committedBytes / (usage.committedBytes + usage.reservedBytes) * 100) + "%" : "0%" }}/></div><small>{formatBytes(usage.reservedBytes)} reserved for active uploads. Your plan allowance is applied by the server.</small></div><div className="settings-group"><h4>Raven cloud storage</h4><div className="setting-row"><span>Stored file data</span><b>{formatBytes(usage.committedBytes)}</b></div><div className="setting-row"><span>Reserved uploads</span><b>{formatBytes(usage.reservedBytes)}</b></div></div></>}
          {browserStorage && <div className="settings-group"><h4>This browser</h4><div className="setting-row"><span>Local browser data</span><b>{formatBytes(browserStorage.usage || 0)}</b></div><div className="setting-row"><span>Browser storage quota</span><b>{browserStorage.quota ? formatBytes(browserStorage.quota) : "Not reported"}</b></div><p className="hint">Browser storage is separate from Raven cloud storage. Clearing it may remove local transfer checkpoints.</p></div>}
        </div>}
        {active === "appearance" && <div className="settings-detail-body"><div className="settings-group"><h4>Theme</h4><p className="muted">Choose the appearance for this browser.</p><div className="theme-options">{(["system", "light", "dark"] as Theme[]).map(value => <button key={value} className={theme === value ? "theme-option selected" : "theme-option"} onClick={() => onThemeChange(value)}><span className={"theme-preview theme-" + value}>{value === "light" ? "☼" : value === "dark" ? "☾" : "◐"}</span><b>{value[0].toUpperCase() + value.slice(1)}</b>{theme === value && <span className="theme-check">✓</span>}</button>)}</div></div><div className="settings-group"><h4>Display</h4><div className="setting-row"><span>Accent colour</span><b>Raven blue</b></div><div className="setting-row"><span>Layout</span><b>Responsive</b></div><div className="setting-row"><span>Reduced motion</span><b>Follows device preference</b></div></div></div>}
        {active === "devices" && <div className="settings-detail-body">
          <div className="settings-info-card"><span>▣</span><div><b>Device access</b><p>Review and manage devices connected to your Raven account.</p></div></div>
          <div className="settings-empty-state"><span>▣</span><b>Device management is not connected yet</b><p>Raven will list your active devices here when secure device-session endpoints are available. No sample devices are shown.</p></div>
        </div>}
        {(message || error) && <div className={error ? "settings-feedback error" : "settings-feedback notice"}>{error || message}</div>}
      </section>
    </div>
  </div>;
}
