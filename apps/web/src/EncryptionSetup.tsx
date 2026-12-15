import { useEffect, useState } from "react";
import { loadDeviceBundle, saveDeviceBundle } from "./device-vault";
import { createEncryptionIdentity, verifyPrivateBundle, type PrivateBundle } from "./crypto";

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
};

async function api(path: string, body?: unknown) {
  const response = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Raven could not prepare this device.");
  return data;
}

export default function EncryptionSetup({ userId, onUnlocked }: {
  userId: string;
  onUnlocked?: (bundle: PrivateBundle | null) => void;
}) {
  const [status, setStatus] = useState("Preparing secure file transfers…");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    const prepare = async () => {
      try {
        const data = await api("/api/v1/keys/me") as KeyResponse;
        if (!active) return;

        if (data.hasEncryptionKey && data.key) {
          try {
            const cached = await loadDeviceBundle(userId, data.key.fingerprint);
            if (cached) {
              verifyPrivateBundle(cached, data.key.keyAgreementPublicKey, data.key.signingPublicKey);
              if (active) {
                onUnlocked?.(cached);
                setStatus("File transfers are ready.");
              }
              return;
            }
          } catch {
            // A failed local unlock must never silently rotate the account identity.
          }
          if (active) {
            setError("This account already has an encryption identity, but its private key is not available on this device. Sign in on the device where Raven was first set up. New-device approval will be available through Raven's device-linking flow.");
            setStatus("This device needs approval.");
            onUnlocked?.(null);
          }
          return;
        }

        if (active) setStatus("Setting up this device…");
        // Key material is generated locally. No encryption password or recovery
        // phrase is requested or displayed to the user.
        const localSecret = Array.from(
          crypto.getRandomValues(new Uint8Array(32)),
          byte => byte.toString(16).padStart(2, "0")
        ).join("");
        const generated = await createEncryptionIdentity(localSecret);
        await api("/api/v1/keys/setup", generated.payload);
        const fingerprint = generated.payload.fingerprint;
        await saveDeviceBundle(userId, fingerprint, generated.privateBundle);
        if (active) {
          onUnlocked?.(generated.privateBundle);
          setStatus("File transfers are ready.");
        }
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : "Raven could not prepare this device.";
        if (active) {
          setError(message);
          setStatus("File transfers could not be prepared.");
          onUnlocked?.(null);
        }
      }
    };

    void prepare();
    return () => {
      active = false;
    };
  }, [userId, onUnlocked]);

  return (
    <section className="crypto-card" aria-live="polite">
      {error ? (
        <>
          <h2>Raven needs another try</h2>
          <p className="error">{error}</p>
        </>
      ) : (
        <p className="muted">{status}</p>
      )}
    </section>
  );
}
