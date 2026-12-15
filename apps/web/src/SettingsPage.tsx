import { useEffect, useState } from "react";

type Theme = "light" | "dark" | "system";
type User = { id: string; email: string; username: string | null; role: string; planId: string };

const API = (import.meta as any).env.VITE_API_BASE_URL ?? ((import.meta as any).env.DEV ? "http://localhost:4000" : "");
type Section = "account" | "privacy" | "transfers" | "notifications" | "storage" | "appearance" | "help" | "about";
const sections: { id: Section; title: string; description: string; icon: string }[] = [
  { id: "account", title: "Account", description: "Profile and sign-in", icon: "◉" },
  { id: "privacy", title: "Privacy", description: "How Raven protects your files", icon: "◇" },
  { id: "transfers", title: "Chats & transfers", description: "Sharing and transfer defaults", icon: "⇄" },
  { id: "notifications", title: "Notifications", description: "Your Raven activity alerts", icon: "♧" },
  { id: "storage", title: "Storage and data", description: "Usage and local browser storage", icon: "▤" },
  { id: "appearance", title: "Appearance", description: "Theme and display", icon: "◐" },
  { id: "help", title: "Help", description: "Guidance and troubleshooting", icon: "?" },
  { id: "about", title: "About", description: "Version and product information", icon: "ⓘ" }
];

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return (value / Math.pow(1024, index)).toFixed(index > 1 ? 2 : 1) + " " + units[index];
}

export default function SettingsPage({ user, theme, onThemeChange, onLogout }: {
  user: User; theme: Theme; onThemeChange: (theme: Theme) => void; onLogout: () => void;
}) {
  const [active, setActive] = useState<Section>("account");
  const [defaultRecipient, setDefaultRecipient] = useState<"registered" | "guest">(() =>
    window.localStorage.getItem("raven-default-recipient") === "guest" ? "guest" : "registered"
  );
  const [usage, setUsage] = useState<{ committedBytes: number; reservedBytes: number } | null>(null);
  const [browserStorage, setBrowserStorage] = useState<{ usage?: number; quota?: number } | null>(null);
  const [storageError, setStorageError] = useState("");

  useEffect(() => {
    if (active !== "storage") return;
    let alive = true;
    Promise.all([
      fetch(API + "/api/v1/storage/usage", { credentials: "include" }).then(async response => {
        if (!response.ok) throw new Error("Could not load Raven storage usage.");
        return response.json();
      }),
      navigator.storage?.estimate ? navigator.storage.estimate() : Promise.resolve({})
    ]).then(([serverUsage, browserUsage]) => {
      if (alive) {
        setUsage(serverUsage);
        setBrowserStorage(browserUsage);
        setStorageError("");
      }
    }).catch(error => { if (alive) setStorageError(error instanceof Error ? error.message : "Storage details are unavailable."); });
    return () => { alive = false; };
  }, [active]);

  function changeDefaultRecipient(value: "registered" | "guest") {
    setDefaultRecipient(value);
    window.localStorage.setItem("raven-default-recipient", value);
  }

  const selected = sections.find(section => section.id === active)!;
  return <div className="settings-page settings-hub">
    <div className="page-intro"><div><p className="eyebrow">PREFERENCES</p><h2>Settings</h2><p className="muted">Manage your Raven account, privacy and transfer experience.</p></div></div>
    <div className="settings-layout">
      <nav className="settings-menu" aria-label="Settings categories">
        {sections.map(section => <button key={section.id} className={active === section.id ? "settings-menu-item active" : "settings-menu-item"} onClick={() => setActive(section.id)}>
          <span className="settings-menu-icon">{section.icon}</span><span className="settings-menu-copy"><b>{section.title}</b><small>{section.description}</small></span><span className="settings-menu-arrow">›</span>
        </button>)}
      </nav>
      <section className="settings-detail content-card">
        <div className="settings-detail-heading"><div><p className="eyebrow">SETTINGS</p><h3>{selected.title}</h3><p className="muted">{selected.description}</p></div></div>
        {active === "account" && <div className="settings-detail-body">
          <div className="settings-profile"><span className="settings-profile-avatar">{(user.username || "R").slice(0, 1).toUpperCase()}</span><div><b>@{user.username}</b><small>Your Raven profile</small></div></div>
          <div className="settings-group"><h4>Profile information</h4><div className="setting-row"><span>Raven username</span><b>@{user.username}</b></div><div className="setting-row"><span>Google account</span><b>{user.email}</b></div><div className="setting-row"><span>Account type</span><b>{user.role === "super_admin" ? "Super administrator" : user.role === "support_admin" ? "Support administrator" : "Standard account"}</b></div><div className="setting-row"><span>Plan</span><b>{user.planId || "Free"}</b></div></div>
          <div className="settings-group"><h4>Sign-in</h4><p className="muted">Raven uses your Google account to sign you in. Your file protection works separately in the background.</p><button className="danger-button" onClick={onLogout}>Sign out of Raven</button></div>
        </div>}
        {active === "privacy" && <div className="settings-detail-body">
          <div className="settings-info-card"><span>◇</span><div><b>End-to-end file protection is on</b><p>Files are encrypted in your browser before upload. Raven's servers and cloud storage receive encrypted file chunks, not the original file contents.</p></div></div>
          <div className="settings-group"><h4>Privacy principles</h4><div className="setting-row"><span>File encryption</span><b className="setting-positive">Automatic</b></div><div className="setting-row"><span>Cloud storage contents</span><b>Encrypted chunks</b></div><div className="setting-row"><span>File history</span><b>Transfer metadata</b></div><div className="setting-row"><span>Encryption prompts</span><b>Hidden from everyday use</b></div></div>
          <p className="hint">Raven does not provide a server-side copy of your file decryption keys. Keep access to your trusted devices so you can continue opening your files.</p>
        </div>}
        {active === "transfers" && <div className="settings-detail-body">
          <div className="settings-group"><h4>Default recipient</h4><p className="muted">Choose which sharing mode is selected when you open the transfer workspace.</p><div className="settings-choice-list">
            <button className={defaultRecipient === "registered" ? "settings-choice selected" : "settings-choice"} onClick={() => changeDefaultRecipient("registered")}><span><b>Raven user</b><small>Send directly to another Raven account</small></span><span>{defaultRecipient === "registered" ? "●" : "○"}</span></button>
            <button className={defaultRecipient === "guest" ? "settings-choice selected" : "settings-choice"} onClick={() => changeDefaultRecipient("guest")}><span><b>Guest link</b><small>Share with someone without a Raven account</small></span><span>{defaultRecipient === "guest" ? "●" : "○"}</span></button>
          </div></div>
          <div className="settings-group"><h4>Transfer basics</h4><div className="setting-row"><span>Maximum file size</span><b>500 MB per file</b></div><div className="setting-row"><span>Upload recovery</span><b>Resumable</b></div><div className="setting-row"><span>Chunk verification</span><b>Automatic</b></div><div className="setting-row"><span>Guest access</span><b>Can be revoked</b></div></div>
        </div>}
        {active === "notifications" && <div className="settings-detail-body">
          <div className="settings-info-card"><span>♧</span><div><b>In-app activity updates</b><p>Raven shows incoming transfer and expiry updates in the Notifications area of your Transfers workspace. Open Transfers to review them and mark them as read.</p></div></div>
          <div className="settings-group"><h4>Current notification channels</h4><div className="setting-row"><span>In-app notifications</span><b className="setting-positive">Available</b></div><div className="setting-row"><span>Email notifications</span><b>Not enabled</b></div><div className="setting-row"><span>Browser push alerts</span><b>Not configured</b></div></div>
          <p className="hint">This screen reports the notification channels currently supported by this Raven build; it does not pretend unsupported channels are enabled.</p>
        </div>}
        {active === "storage" && <div className="settings-detail-body">
          {storageError && <p className="error">{storageError}</p>}
          {!usage && !storageError && <p className="muted">Loading storage information…</p>}
          {usage && <><div className="settings-storage-total"><span>Cloud storage currently used</span><b>{formatBytes(usage.committedBytes)}</b><div className="settings-storage-bar"><span style={{ width: usage.committedBytes + usage.reservedBytes > 0 ? Math.min(100, usage.committedBytes / (usage.committedBytes + usage.reservedBytes) * 100) + "%" : "0%" }}/></div><small>{formatBytes(usage.reservedBytes)} reserved for active uploads. Your plan allowance is applied by the server.</small></div><div className="settings-group"><h4>Storage details</h4><div className="setting-row"><span>Stored file data</span><b>{formatBytes(usage.committedBytes)}</b></div><div className="setting-row"><span>Reserved uploads</span><b>{formatBytes(usage.reservedBytes)}</b></div></div></>}
          {browserStorage && <div className="settings-group"><h4>This browser</h4><div className="setting-row"><span>Local browser data in use</span><b>{formatBytes(browserStorage.usage || 0)}</b></div><div className="setting-row"><span>Browser storage quota</span><b>{browserStorage.quota ? formatBytes(browserStorage.quota) : "Not reported"}</b></div><p className="hint">Browser storage includes local transfer checkpoints and other site data. It is separate from your Raven cloud storage.</p></div>}
        </div>}
        {active === "appearance" && <div className="settings-detail-body"><div className="settings-group"><h4>Theme</h4><p className="muted">Choose the appearance for this browser.</p><div className="theme-options">{(["light", "dark", "system"] as Theme[]).map(value => <button key={value} className={theme === value ? "theme-option selected" : "theme-option"} onClick={() => onThemeChange(value)}><span className={"theme-preview theme-" + value}>{value === "light" ? "☼" : value === "dark" ? "☾" : "◐"}</span><b>{value[0].toUpperCase() + value.slice(1)}</b>{theme === value && <span className="theme-check">✓</span>}</button>)}</div></div><div className="settings-group"><h4>Display</h4><div className="setting-row"><span>Layout</span><b>Responsive</b></div><div className="setting-row"><span>Device preference</span><b>Automatic</b></div></div></div>}
        {active === "help" && <div className="settings-detail-body"><div className="settings-info-card"><span>?</span><div><b>Need help with a transfer?</b><p>If an upload stops, return to the Transfers page, select the same original file and use its saved resume option. Keep this browser's site data intact until the transfer completes.</p></div></div><div className="settings-group"><h4>Common guidance</h4><div className="setting-row"><span>Upload failed</span><b>Resume from Transfers</b></div><div className="setting-row"><span>Guest link unavailable</span><b>Ask sender for a new link</b></div><div className="setting-row"><span>Large download</span><b>Use a stable connection</b></div></div></div>}
        {active === "about" && <div className="settings-detail-body"><div className="settings-about-mark">R</div><h2 className="settings-about-title">Raven Works</h2><p className="muted">Secure file transfer, anywhere.</p><div className="settings-group"><div className="setting-row"><span>Version</span><b>1 · Preview</b></div><div className="setting-row"><span>Storage</span><b>Backblaze B2</b></div><div className="setting-row"><span>Transfer architecture</span><b>Chunked and resumable</b></div></div></div>}
      </section>
    </div>
  </div>;
}
