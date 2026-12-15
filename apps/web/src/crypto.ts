import { argon2id } from "hash-wasm";
import { generateMnemonic, mnemonicToSeed, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { ed25519, x25519 } from "@noble/curves/ed25519";

const FORMAT_VERSION = 1;
const ARGON2 = { memorySize: 65536, iterations: 3, parallelism: 1, hashLength: 32 };
const encoder = new TextEncoder();

export type KeyWrapper = {
  formatVersion: number;
  kdfAlgorithm: "Argon2id" | "HKDF-SHA-256";
  kdfParameters: Record<string, number | string>;
  salt: string;
  nonce: string;
  ciphertext: string;
};

export type KeySetupPayload = {
  keyVersion: number;
  keyAgreementAlgorithm: "X25519";
  keyAgreementPublicKey: string;
  signingAlgorithm: "Ed25519";
  signingPublicKey: string;
  fingerprint: string;
  passwordWrapper: KeyWrapper;
  recoveryWrapper: KeyWrapper;
};

export type PrivateBundle = {
  version: 1;
  x25519PrivateKey: string;
  ed25519PrivateKey: string;
};

const toBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};
const fromBase64 = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => { const copy = new Uint8Array(bytes.length); copy.set(bytes); return copy.buffer; };
const concat = (...parts: Uint8Array[]) => {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
};

async function passwordKey(password: string, salt: Uint8Array) {
  return argon2id({
    password,
    salt,
    parallelism: ARGON2.parallelism,
    iterations: ARGON2.iterations,
    memorySize: ARGON2.memorySize,
    hashLength: ARGON2.hashLength,
    outputType: "binary"
  }) as Promise<Uint8Array>;
}

async function recoveryKey(mnemonic: string, salt: Uint8Array) {
  const seed = await mnemonicToSeed(mnemonic);
  const material = await crypto.subtle.importKey("raw", toArrayBuffer(seed), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: toArrayBuffer(salt), info: toArrayBuffer(encoder.encode("RAVEN-RECOVERY-WRAPPER-v1")) },
    material,
    256
  );
  return new Uint8Array(bits);
}

async function encryptBundle(bundle: PrivateBundle, keyBytes: Uint8Array, wrapperType: "password" | "recovery", salt: Uint8Array, kdfAlgorithm: KeyWrapper["kdfAlgorithm"], kdfParameters: KeyWrapper["kdfParameters"]): Promise<KeyWrapper> {
  const nonce = randomBytes(12);
  const aad = encoder.encode(`RAVEN-PRIVATE-KEY-WRAPPER:v${FORMAT_VERSION}:${wrapperType}`);
  const key = await crypto.subtle.importKey("raw", toArrayBuffer(keyBytes), "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad), tagLength: 128 }, key, toArrayBuffer(encoder.encode(JSON.stringify(bundle))));
  return {
    formatVersion: FORMAT_VERSION,
    kdfAlgorithm,
    kdfParameters,
    salt: toBase64(salt),
    nonce: toBase64(nonce),
    ciphertext: toBase64(new Uint8Array(ciphertext))
  };
}

async function decryptBundle(wrapper: KeyWrapper, keyBytes: Uint8Array, wrapperType: "password" | "recovery"): Promise<PrivateBundle> {
  if (wrapper.formatVersion !== FORMAT_VERSION) throw new Error("This encryption format is not supported by this version of Raven.");
  const key = await crypto.subtle.importKey("raw", toArrayBuffer(keyBytes), "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM",
    iv: toArrayBuffer(fromBase64(wrapper.nonce)),
    additionalData: toArrayBuffer(encoder.encode(`RAVEN-PRIVATE-KEY-WRAPPER:v${FORMAT_VERSION}:${wrapperType}`)),
    tagLength: 128
  }, key, toArrayBuffer(fromBase64(wrapper.ciphertext)));
  return JSON.parse(new TextDecoder().decode(plaintext)) as PrivateBundle;
}

export async function createEncryptionIdentity(password: string): Promise<{ payload: KeySetupPayload; recoveryPhrase: string; privateBundle: PrivateBundle }> {
  if (password.length < 12) throw new Error("Use an encryption password with at least 12 characters.");
  const xPrivate = x25519.utils.randomSecretKey();
  const edPrivate = ed25519.utils.randomSecretKey();
  const xPublic = x25519.getPublicKey(xPrivate);
  const edPublic = ed25519.getPublicKey(edPrivate);
  const bundle: PrivateBundle = {
    version: 1,
    x25519PrivateKey: toBase64(xPrivate),
    ed25519PrivateKey: toBase64(edPrivate)
  };

  const phrase = generateMnemonic(wordlist, 128);
  const passwordSalt = randomBytes(16);
  const recoverySalt = randomBytes(16);
  const passKey = await passwordKey(password, passwordSalt);
  const recoverKey = await recoveryKey(phrase, recoverySalt);
  const passwordWrapper = await encryptBundle(bundle, passKey, "password", passwordSalt, "Argon2id", ARGON2);
  const recoveryWrapper = await encryptBundle(bundle, recoverKey, "recovery", recoverySalt, "HKDF-SHA-256", { hash: "SHA-256", info: "RAVEN-RECOVERY-WRAPPER-v1" });

  const fingerprintInput = concat(
    encoder.encode("RAVEN-IDENTITY-FINGERPRINT-v1\0X25519\0"),
    xPublic,
    encoder.encode("\0Ed25519\0"),
    edPublic
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", fingerprintInput));
  const fingerprint = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");

  return {
    recoveryPhrase: phrase,
    privateBundle: bundle,
    payload: {
      keyVersion: 1,
      keyAgreementAlgorithm: "X25519",
      keyAgreementPublicKey: toBase64(xPublic),
      signingAlgorithm: "Ed25519",
      signingPublicKey: toBase64(edPublic),
      fingerprint,
      passwordWrapper,
      recoveryWrapper
    }
  };
}

export async function unlockWithPassword(password: string, wrapper: KeyWrapper) {
  const salt = fromBase64(wrapper.salt);
  const key = await passwordKey(password, salt);
  return decryptBundle(wrapper, key, "password");
}

export async function unlockWithRecoveryPhrase(phrase: string, wrapper: KeyWrapper) {
  const normalized = phrase.trim().toLowerCase().replace(/\s+/g, " ");
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase.");
  const salt = fromBase64(wrapper.salt);
  const key = await recoveryKey(normalized, salt);
  return decryptBundle(wrapper, key, "recovery");
}

export function verifyPrivateBundle(bundle: PrivateBundle, xPublicBase64: string, edPublicBase64: string) {
  if (bundle.version !== 1) throw new Error("Unsupported private key bundle version.");
  const xPrivate = fromBase64(bundle.x25519PrivateKey);
  const edPrivate = fromBase64(bundle.ed25519PrivateKey);
  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);
  if (!same(x25519.getPublicKey(xPrivate), fromBase64(xPublicBase64)) ||
      !same(ed25519.getPublicKey(edPrivate), fromBase64(edPublicBase64))) {
    throw new Error("The encrypted private keys do not match this Raven public identity.");
  }
}

export async function createPasswordWrapper(bundle: PrivateBundle, password: string): Promise<KeyWrapper> {
  if (password.length < 12) throw new Error("Use an encryption password with at least 12 characters.");
  const salt = randomBytes(16);
  const key = await passwordKey(password, salt);
  return encryptBundle(bundle, key, "password", salt, "Argon2id", ARGON2);
}

export function signWrapperUpdateChallenge(bundle: PrivateBundle, challenge: string): string {
  if (bundle.version !== 1 || !challenge) throw new Error("Invalid key-wrapper update challenge.");
  const signature = ed25519.sign(encoder.encode(`RAVEN-KEY-WRAPPER-UPDATE-v1\\n${challenge}`), fromBase64(bundle.ed25519PrivateKey));
  return toBase64(signature);
}
