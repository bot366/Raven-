import { useEffect, useMemo, useState } from "react";
import { loadDeviceBundle, saveDeviceBundle } from "./device-vault";
import {
  createEncryptionIdentity,
  createPasswordWrapper,
  signWrapperUpdateChallenge,
  unlockWithPassword,
  unlockWithRecoveryPhrase,
  verifyPrivateBundle,
  type KeyWrapper,
  type PrivateBundle
} from "./crypto";

const API = (import.meta as any).env.VITE_API_BASE_URL ?? ((import.meta as any).env.DEV ? "http://localhost:4000" : "");

type KeyRecord = {
  keyVersion: number;
  keyAgreementPublicKey: string;
  signingPublicKey: string;
  fingerprint: string;
};
type KeyResponse = {
  hasEncryptionKey: boolean;
  key: KeyRecord | null;
  wrappers: { password?: KeyWrapper; recovery?: KeyWrapper } | null;
};

async function api(path: string, body?: unknown) {
  const response = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "The request could not be completed.");
  return data;
}


function PasswordField(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [visible, setVisible] = useState(false);
  return <div className="password-field">
    <input {...props} type={visible ? "text" : "password"} />
    <button className="password-toggle" type="button" aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible} onClick={() => setVisible(value => !value)}>
      {visible ? "Hide" : "Show"}
    </button>
  </div>;
}

function normalizePhrase(value: string) {
  return value.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

export default function EncryptionSetup({ userId, onUnlocked }: { userId: string; onUnlocked?: (bundle: PrivateBundle | null) => void }) {
  const [record, setRecord] = useState<KeyResponse | null>(null);
  const [phase, setPhase] = useState<"loading" | "setup" | "confirm" | "unlock" | "resetPassword" | "ready">("loading");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [recoveryPhrase, setRecoveryPhrase] = useState("");
  const [phraseConfirmation, setPhraseConfirmation] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [pending, setPending] = useState<Awaited<ReturnType<typeof createEncryptionIdentity>> | null>(null);
  const [privateBundle, setPrivateBundle] = useState<PrivateBundle | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await api("/api/v1/keys/me") as KeyResponse;
        if (!active) return;
        setRecord(data);
        if (data.hasEncryptionKey && data.key) {
          try {
            const cached = await loadDeviceBundle(userId, data.key.fingerprint);
            if (cached) {
              verifyPrivateBundle(cached, data.key.keyAgreementPublicKey, data.key.signingPublicKey);
              if (!active) return;
              setPrivateBundle(cached);
              setPhase("ready");
              return;
            }
          } catch {
            // Stale local device data falls back to the legacy recovery flow.
          }
          if (active) setPhase("unlock");
          return;
        }

        // First device: provision the account identity silently. A random local-only
        // secret wraps the private bundle; the browser vault keeps it on this device.
        const localSecret = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
        const generated = await createEncryptionIdentity(localSecret);
        await api("/api/v1/keys/setup", generated.payload);
        const next: KeyResponse = {
          hasEncryptionKey: true,
          key: {
            keyVersion: generated.payload.keyVersion,
            keyAgreementPublicKey: generated.payload.keyAgreementPublicKey,
            signingPublicKey: generated.payload.signingPublicKey,
            fingerprint: generated.payload.fingerprint
          },
          wrappers: { password: generated.payload.passwordWrapper, recovery: generated.payload.recoveryWrapper }
        };
        await saveDeviceBundle(userId, next.key!.fingerprint, generated.privateBundle);
        if (!active) return;
        setRecord(next);
        setPrivateBundle(generated.privateBundle);
        setPhase("ready");
      } catch (failure) {
        if (!active) return;
        setError(failure instanceof Error ? failure.message : "Could not prepare this device.");
        setPhase("setup");
      }
    })();
    return () => { active = false; };
  }, [userId]);

  useEffect(() => { onUnlocked?.(privateBundle); }, [privateBundle, onUnlocked]);

  useEffect(() => {
    if (!privateBundle || !record?.key) return;
    saveDeviceBundle(userId, record.key.fingerprint, privateBundle).catch(failure => {
      setError(failure instanceof Error ? failure.message : "This browser could not remember the trusted device.");
    });
  }, [privateBundle, record, userId]);

  const words = useMemo(() => pending?.recoveryPhrase.split(" ") ?? [], [pending]);

  async function beginSetup(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (password.length < 12) return setError("Your encryption password must be at least 12 characters.");
    if (password !== confirmPassword) return setError("The two passwords do not match.");
    setBusy(true);
    try {
      const generated = await createEncryptionIdentity(password);
      setPending(generated);
      setPhase("confirm");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not create your encryption identity.");
    } finally {
      setBusy(false);
    }
  }

  async function finishSetup(event: React.FormEvent) {
    event.preventDefault();
    if (!pending) return;
    setError("");
    if (normalizePhrase(phraseConfirmation) !== normalizePhrase(pending.recoveryPhrase)) {
      return setError("The recovery phrase does not match. Check all 12 words in the correct order.");
    }
    setBusy(true);
    try {
      await api("/api/v1/keys/setup", pending.payload);
      const next: KeyResponse = {
        hasEncryptionKey: true,
        key: {
          keyVersion: pending.payload.keyVersion,
          keyAgreementPublicKey: pending.payload.keyAgreementPublicKey,
          signingPublicKey: pending.payload.signingPublicKey,
          fingerprint: pending.payload.fingerprint
        },
        wrappers: {
          password: pending.payload.passwordWrapper,
          recovery: pending.payload.recoveryWrapper
        }
      };
      setRecord(next);
      setPrivateBundle(pending.privateBundle);
      setPending(null);
      setPassword("");
      setConfirmPassword("");
      setPhase("ready");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save your encryption identity.");
    } finally {
      setBusy(false);
    }
  }

  async function unlock(event: React.FormEvent) {
    event.preventDefault();
    if (!record?.key || !record.wrappers) return;
    setBusy(true);
    setError("");
    try {
      const wrapper = useRecovery ? record.wrappers.recovery : record.wrappers.password;
      if (!wrapper) throw new Error("The requested recovery wrapper is not available.");
      const bundle = useRecovery
        ? await unlockWithRecoveryPhrase(recoveryPhrase, wrapper)
        : await unlockWithPassword(password, wrapper);
      verifyPrivateBundle(bundle, record.key.keyAgreementPublicKey, record.key.signingPublicKey);
      setPrivateBundle(bundle);
      setPassword("");
      setRecoveryPhrase("");
      if (useRecovery) {
        setUseRecovery(false);
        setPhase("resetPassword");
      } else {
        setPhase("ready");
      }
    } catch {
      setError("Could not unlock this encryption identity. Check your password or recovery phrase.");
    } finally {
      setBusy(false);
    }
  }


  async function saveNewPassword(event: React.FormEvent) {
    event.preventDefault();
    if (!privateBundle || !record?.key) return;
    setError("");
    if (newPassword.length < 12) return setError("Your encryption password must be at least 12 characters.");
    if (newPassword !== confirmNewPassword) return setError("The two new passwords do not match.");
    setBusy(true);
    try {
      const wrapper = await createPasswordWrapper(privateBundle, newPassword);
      const verified = await unlockWithPassword(newPassword, wrapper);
      verifyPrivateBundle(verified, record.key.keyAgreementPublicKey, record.key.signingPublicKey);
      const challengeData = await api("/api/v1/keys/wrappers/password/challenge");
      const signature = signWrapperUpdateChallenge(privateBundle, challengeData.challenge);
      await api("/api/v1/keys/wrappers/password", { passwordWrapper: wrapper, challenge: challengeData.challenge, signature });
      setRecord({ ...record, wrappers: { ...(record.wrappers ?? {}), password: wrapper } });
      setNewPassword("");
      setConfirmNewPassword("");
      setPhase("ready");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not update your encryption password.");
    } finally {
      setBusy(false);
    }
  }

  if (phase === "loading") return <section className="crypto-card"><p className="muted">Checking your encryption identity…</p></section>;

  if (phase === "setup") return (
    <section className="crypto-card">
      <p className="eyebrow">FILE PROTECTION SETUP</p>
      <h2>Set up private file protection.</h2>
      <p className="muted">Raven creates and manages your encryption keys automatically in this browser. This separate password protects access to them; it is not your Google password.</p>
      <form onSubmit={beginSetup}>
        <label>Encryption password
          <PasswordField autoComplete="new-password" minLength={12} value={password} onChange={event => setPassword(event.target.value)} required />
        </label>
        <label>Confirm encryption password
          <PasswordField autoComplete="new-password" minLength={12} value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} required />
        </label>
        <p className="hint">Use at least 12 characters. This is not your Google password.</p>
        <button disabled={busy}>{busy ? "Setting up…" : "Enable file protection"}</button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  );

  if (phase === "confirm" && pending) return (
    <section className="crypto-card">
      <p className="eyebrow">SAVE YOUR RECOVERY PHRASE</p>
      <h2>This is your only recovery copy.</h2>
      <p className="muted">Write these 12 words down in order and keep them somewhere private and secure. Raven does not receive or store this phrase. Anyone who has it may be able to unlock your encryption identity.</p>
      <div className="recovery-grid">
        {words.map((word, index) => <div className="recovery-word" key={index}><span>{index + 1}</span><b>{word}</b></div>)}
      </div>
      <form onSubmit={finishSetup}>
        <label>Confirm your 12-word phrase
          <textarea rows={3} value={phraseConfirmation} onChange={event => setPhraseConfirmation(event.target.value)} placeholder="Type all 12 words in order" required />
        </label>
        <p className="hint">Setup will finish only after the phrase is confirmed.</p>
        <button disabled={busy}>{busy ? "Securing your keys…" : "I have saved my recovery phrase"}</button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  );

  if (phase === "unlock" && record?.key) return (
    <section className="crypto-card">
      <p className="eyebrow">FILE PROTECTION LOCKED</p>
      <h2>Unlock file protection.</h2>
      <p className="muted">Your file-protection data is locked. Unlock it locally to send and receive files; it is never sent to Raven.</p>
      <form onSubmit={unlock}>
        {useRecovery ? (
          <label>12-word recovery phrase
            <textarea rows={3} value={recoveryPhrase} onChange={event => setRecoveryPhrase(event.target.value)} placeholder="Enter your 12 words in order" required />
          </label>
        ) : (
          <label>Encryption password
            <PasswordField autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required />
          </label>
        )}
        <button disabled={busy}>{busy ? "Unlocking…" : "Unlock Raven"}</button>
      </form>
      <button className="link" type="button" onClick={() => { setUseRecovery(!useRecovery); setError(""); }}>Use {useRecovery ? "encryption password" : "recovery phrase"} instead</button>
      {error && <p className="error">{error}</p>}
    </section>
  );


  if (phase === "resetPassword" && privateBundle) return (
    <section className="crypto-card">
      <p className="eyebrow">UPDATE PROTECTION PASSWORD</p>
      <h2>Set a new protection password.</h2>
      <p className="muted">Your recovery phrase restored access to your file protection. Choose a new password for future unlocks.</p>
      <form onSubmit={saveNewPassword}>
        <label>New encryption password
          <PasswordField autoComplete="new-password" minLength={12} value={newPassword} onChange={event => setNewPassword(event.target.value)} required />
        </label>
        <label>Confirm new encryption password
          <PasswordField autoComplete="new-password" minLength={12} value={confirmNewPassword} onChange={event => setConfirmNewPassword(event.target.value)} required />
        </label>
        <button disabled={busy}>{busy ? "Updating…" : "Save new password"}</button>
      </form>
      <button className="link" type="button" onClick={() => { setPhase("ready"); setError(""); }}>Not now</button>
      {error && <p className="error">{error}</p>}
    </section>
  );

  return (
    <section className="crypto-card">
      <div className="crypto-heading">
        <div><p className="eyebrow">ENCRYPTION READY</p><h2>File protection is ready.</h2></div>
        <span className="status-dot" aria-label="Unlocked" />
      </div>
      <p className="muted">Raven has unlocked file protection in this browser tab. Lock it when you finish. Closing or refreshing the tab will require another unlock.</p>
      {record?.key && <div className="fingerprint"><span>Key fingerprint · v{record.key.keyVersion}</span><code>{record.key.fingerprint.match(/.{1,4}/g)?.join(" ")}</code></div>}
      <button className="secondary" onClick={() => { setPhase("resetPassword"); setError(""); }}>Change protection password</button>
      <button className="secondary" onClick={() => { setPrivateBundle(null); setPhase("unlock"); setError(""); }}>Lock file protection</button>
      {!privateBundle && <p className="hint">Your keys are locked.</p>}
    </section>
  );
}
