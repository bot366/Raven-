import { ed25519, x25519 } from "@noble/curves/ed25519";

const encoder = new TextEncoder();
const PROTOCOL_VERSION = 1;
const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const toB64 = (bytes: Uint8Array) => {
  let value = "";
  for (let i=0;i<bytes.length;i+=0x8000) value += String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return btoa(value);
};
const fromB64 = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const owned = (value: Uint8Array) => { const copy = new Uint8Array(value.length); copy.set(value); return copy.buffer; };
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n,p)=>n+p.length,0)); let offset=0;
  for (const part of parts) { out.set(part,offset); offset+=part.length; }
  return out;
};
const hex = (bytes: Uint8Array) => Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const unhex = (value: string) => {
  if (!/^(?:[a-f0-9]{2})+$/i.test(value)) throw new Error("Invalid SHA-256 digest.");
  return Uint8Array.from(value.match(/.{2}/g)!,b=>parseInt(b,16));
};

export type EncryptedChunk = {
  protocolVersion: 1;
  transferId: string;
  chunkIndex: number;
  plaintextSize: number;
  nonce: string;
  ciphertext: Uint8Array;
  sha256: string;
};

async function chunkKey(fileKey: Uint8Array, transferId: string, index: number) {
  const material = await crypto.subtle.importKey("raw",owned(fileKey),"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({
    name:"HKDF",hash:"SHA-256",salt:owned(encoder.encode("RAVEN-CHUNK-SALT-v1")),
    info:owned(encoder.encode(`RAVEN-CHUNK-KEY-v1\0${transferId}\0${index}`))
  },material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
function chunkAad(transferId: string,index: number,plaintextSize: number) {
  return encoder.encode(`RAVEN-CHUNK-AAD-v1\0${PROTOCOL_VERSION}\0${transferId}\0${index}\0${plaintextSize}`);
}
export function createGuestRecipientKeys() {
  const privateKey=x25519.utils.randomSecretKey();
  return {privateKey:toB64(privateKey),publicKey:toB64(x25519.getPublicKey(privateKey))};
}
export function createGuestAccessToken() { return toB64(randomBytes(32)); }

export function createTransferFileKey() { return randomBytes(32); }

export async function encryptTransferChunk(fileKey: Uint8Array,transferId: string,index: number,plaintext: Uint8Array): Promise<EncryptedChunk> {
  if (fileKey.length!==32 || !transferId || !Number.isSafeInteger(index) || index<0 || plaintext.length===0) throw new Error("Invalid chunk encryption input.");
  const key=await chunkKey(fileKey,transferId,index);
  const nonce=randomBytes(12);
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt(
    {name:"AES-GCM",iv:owned(nonce),additionalData:owned(chunkAad(transferId,index,plaintext.length)),tagLength:128},
    key,owned(plaintext)
  ));
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",owned(ciphertext)));
  return {protocolVersion:1,transferId,chunkIndex:index,plaintextSize:plaintext.length,nonce:toB64(nonce),ciphertext,sha256:hex(digest)};
}

export async function decryptTransferChunk(fileKey: Uint8Array,chunk: EncryptedChunk): Promise<Uint8Array> {
  if (chunk.protocolVersion!==1 || fileKey.length!==32 || chunk.nonce.length<16 || chunk.ciphertext.length<16) throw new Error("Unsupported or malformed encrypted chunk.");
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",owned(chunk.ciphertext)));
  if (hex(digest)!==chunk.sha256) throw new Error("Encrypted chunk integrity check failed.");
  const key=await chunkKey(fileKey,chunk.transferId,chunk.chunkIndex);
  const plain=await crypto.subtle.decrypt({
    name:"AES-GCM",iv:owned(fromB64(chunk.nonce)),
    additionalData:owned(chunkAad(chunk.transferId,chunk.chunkIndex,chunk.plaintextSize)),tagLength:128
  },key,owned(chunk.ciphertext));
  if (plain.byteLength!==chunk.plaintextSize) throw new Error("Decrypted chunk length mismatch.");
  return new Uint8Array(plain);
}

export type KeyEnvelope = {
  protocolVersion: 1;
  transferId: string;
  recipientKeyVersion: number;
  ephemeralPublicKey: string;
  salt: string;
  nonce: string;
  ciphertext: string;
  senderSigningPublicKey: string;
  signature: string;
};
function envelopePayload(value: Omit<KeyEnvelope,"signature">) {
  return encoder.encode([
    "RAVEN-KEY-ENVELOPE-v1",value.protocolVersion,value.transferId,value.recipientKeyVersion,
    value.ephemeralPublicKey,value.salt,value.nonce,value.ciphertext,value.senderSigningPublicKey
  ].join("\n"));
}
async function envelopeAesKey(shared: Uint8Array,salt: Uint8Array,transferId: string,recipientVersion: number) {
  const material=await crypto.subtle.importKey("raw",owned(shared),"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({
    name:"HKDF",hash:"SHA-256",salt:owned(salt),
    info:owned(encoder.encode(`RAVEN-ENVELOPE-KEY-v1\0${transferId}\0${recipientVersion}`))
  },material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
export async function createRecipientEnvelope(args:{
  fileKey:Uint8Array; transferId:string; recipientKeyVersion:number; recipientX25519PublicKey:string;
  senderEd25519PrivateKey:string; senderEd25519PublicKey:string;
}):Promise<KeyEnvelope> {
  if(args.fileKey.length!==32 || !args.transferId || args.recipientKeyVersion<1) throw new Error("Invalid envelope input.");
  const ephemeralPrivate=x25519.utils.randomSecretKey();
  const ephemeralPublic=x25519.getPublicKey(ephemeralPrivate);
  const shared=x25519.getSharedSecret(ephemeralPrivate,fromB64(args.recipientX25519PublicKey));
  if(shared.every(b=>b===0)) throw new Error("Invalid recipient public key.");
  const salt=randomBytes(32),nonce=randomBytes(12);
  const key=await envelopeAesKey(shared,salt,args.transferId,args.recipientKeyVersion);
  const aad=encoder.encode(`RAVEN-ENVELOPE-AAD-v1\0${args.transferId}\0${args.recipientKeyVersion}`);
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:owned(nonce),additionalData:owned(aad),tagLength:128},key,owned(args.fileKey)));
  const unsigned:Omit<KeyEnvelope,"signature">={
    protocolVersion:1,transferId:args.transferId,recipientKeyVersion:args.recipientKeyVersion,
    ephemeralPublicKey:toB64(ephemeralPublic),salt:toB64(salt),nonce:toB64(nonce),ciphertext:toB64(ciphertext),
    senderSigningPublicKey:args.senderEd25519PublicKey
  };
  const signature=ed25519.sign(envelopePayload(unsigned),fromB64(args.senderEd25519PrivateKey));
  return {...unsigned,signature:toB64(signature)};
}
export async function openRecipientEnvelope(args:{
  envelope:KeyEnvelope; recipientX25519PrivateKey:string; expectedSenderEd25519PublicKey:string;
}):Promise<Uint8Array> {
  const {signature,...unsigned}=args.envelope;
  if(unsigned.protocolVersion!==1 || unsigned.senderSigningPublicKey!==args.expectedSenderEd25519PublicKey) throw new Error("Sender identity does not match the expected key.");
  if(!ed25519.verify(fromB64(signature),envelopePayload(unsigned),fromB64(args.expectedSenderEd25519PublicKey))) throw new Error("Envelope signature verification failed.");
  const shared=x25519.getSharedSecret(fromB64(args.recipientX25519PrivateKey),fromB64(unsigned.ephemeralPublicKey));
  if(shared.every(b=>b===0)) throw new Error("Invalid ephemeral key.");
  const key=await envelopeAesKey(shared,fromB64(unsigned.salt),unsigned.transferId,unsigned.recipientKeyVersion);
  const aad=encoder.encode(`RAVEN-ENVELOPE-AAD-v1\0${unsigned.transferId}\0${unsigned.recipientKeyVersion}`);
  const fileKey=await crypto.subtle.decrypt({name:"AES-GCM",iv:owned(fromB64(unsigned.nonce)),additionalData:owned(aad),tagLength:128},key,owned(fromB64(unsigned.ciphertext)));
  if(fileKey.byteLength!==32) throw new Error("Invalid file-key envelope.");
  return new Uint8Array(fileKey);
}

export type LocalCheckpointKey = { salt:string; nonce:string; ciphertext:string };

async function checkpointWrappingKey(privateKeyBase64:string,salt:Uint8Array,transferId:string) {
  const material=await crypto.subtle.importKey("raw",owned(fromB64(privateKeyBase64)),"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({
    name:"HKDF",hash:"SHA-256",salt:owned(salt),
    info:owned(encoder.encode("RAVEN-LOCAL-CHECKPOINT-v1\0"+transferId))
  },material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}

export async function wrapTransferFileKey(fileKey:Uint8Array,privateKeyBase64:string,transferId:string):Promise<LocalCheckpointKey> {
  if(fileKey.length!==32||!transferId)throw new Error("Invalid local checkpoint key.");
  const salt=randomBytes(16),nonce=randomBytes(12);
  const key=await checkpointWrappingKey(privateKeyBase64,salt,transferId);
  const ciphertext=await crypto.subtle.encrypt({
    name:"AES-GCM",iv:owned(nonce),
    additionalData:owned(encoder.encode("RAVEN-LOCAL-CHECKPOINT-AAD-v1\0"+transferId)),tagLength:128
  },key,owned(fileKey));
  return {salt:toB64(salt),nonce:toB64(nonce),ciphertext:toB64(new Uint8Array(ciphertext))};
}

export async function unwrapTransferFileKey(wrapper:LocalCheckpointKey,privateKeyBase64:string,transferId:string):Promise<Uint8Array> {
  const key=await checkpointWrappingKey(privateKeyBase64,fromB64(wrapper.salt),transferId);
  const plaintext=await crypto.subtle.decrypt({
    name:"AES-GCM",iv:owned(fromB64(wrapper.nonce)),
    additionalData:owned(encoder.encode("RAVEN-LOCAL-CHECKPOINT-AAD-v1\0"+transferId)),tagLength:128
  },key,owned(fromB64(wrapper.ciphertext)));
  if(plaintext.byteLength!==32)throw new Error("The saved transfer checkpoint is invalid.");
  return new Uint8Array(plaintext);
}
