import type { PrivateBundle } from "./crypto";

type VaultRecord = {
  userId: string;
  fingerprint: string;
  key: CryptoKey;
  iv: ArrayBuffer;
  ciphertext: ArrayBuffer;
};

const DB_NAME = "raven-device-vault";
const STORE_NAME = "identities";

function openVault(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "userId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Device storage is unavailable."));
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openVault();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode);
      const request = run(transaction.objectStore(STORE_NAME));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Device storage operation failed."));
      transaction.onabort = () => reject(transaction.error || new Error("Device storage transaction was aborted."));
    });
  } finally {
    db.close();
  }
}

/**
 * Keeps the user's existing identity available on this trusted browser without
 * asking for a separate encryption password on every visit. The wrapping key is
 * non-extractable and stored as a browser CryptoKey in IndexedDB; private key
 * material is stored only as authenticated ciphertext.
 */
export async function saveDeviceBundle(userId: string, fingerprint: string, bundle: PrivateBundle): Promise<void> {
  if (!userId || !fingerprint || !globalThis.crypto?.subtle || !globalThis.indexedDB) {
    throw new Error("This browser does not support secure device storage.");
  }
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode("RAVEN-DEVICE-VAULT-v1\0" + userId + "\0" + fingerprint);
  const plaintext = new TextEncoder().encode(JSON.stringify(bundle));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, key, plaintext);
  await withStore("readwrite", store => store.put({
    userId, fingerprint, key, iv: iv.buffer.slice(0), ciphertext
  } satisfies VaultRecord));
}

export async function loadDeviceBundle(userId: string, fingerprint: string): Promise<PrivateBundle | null> {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle) return null;
  const record = await withStore("readonly", store => store.get(userId)) as VaultRecord | undefined;
  if (!record || record.fingerprint !== fingerprint) return null;
  const aad = new TextEncoder().encode("RAVEN-DEVICE-VAULT-v1\0" + userId + "\0" + fingerprint);
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: record.iv, additionalData: aad, tagLength: 128
  }, record.key, record.ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext)) as PrivateBundle;
}

export async function clearDeviceBundle(userId: string): Promise<void> {
  if (!globalThis.indexedDB) return;
  await withStore("readwrite", store => store.delete(userId));
}
