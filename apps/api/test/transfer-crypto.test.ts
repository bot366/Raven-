import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ed25519, x25519 } from "@noble/curves/ed25519";
import { createTransferFileKey, encryptTransferChunk, decryptTransferChunk, createRecipientEnvelope, openRecipientEnvelope, wrapTransferFileKey, unwrapTransferFileKey } from "../../web/src/transfer-crypto.ts";

const b64=(v:Uint8Array)=>Buffer.from(v).toString("base64");

describe("Raven transfer cryptographic protocol v1",()=>{
  it("encrypts and decrypts a chunk and detects ciphertext tampering",async()=>{
    const fileKey=createTransferFileKey();
    const source=new TextEncoder().encode("Raven resumable encrypted chunk test");
    const chunk=await encryptTransferChunk(fileKey,"transfer-test-01",0,source);
    const plain=await decryptTransferChunk(fileKey,chunk);
    assert.deepEqual(plain,source);
    const tampered={...chunk,ciphertext:new Uint8Array(chunk.ciphertext)};
    tampered.ciphertext[0]^=1;
    await assert.rejects(()=>decryptTransferChunk(fileKey,tampered));
  });

  it("wraps resumable file keys locally without persisting private keys",async()=>{
    const privateKey=x25519.utils.randomSecretKey();
    const otherPrivateKey=x25519.utils.randomSecretKey();
    const fileKey=createTransferFileKey();
    const wrapped=await wrapTransferFileKey(fileKey,b64(privateKey),"transfer-checkpoint-01");
    const restored=await unwrapTransferFileKey(wrapped,b64(privateKey),"transfer-checkpoint-01");
    assert.deepEqual(restored,fileKey);
    await assert.rejects(()=>unwrapTransferFileKey(wrapped,b64(otherPrivateKey),"transfer-checkpoint-01"));
    await assert.rejects(()=>unwrapTransferFileKey(wrapped,b64(privateKey),"different-transfer"));
  });
  it("wraps a file key to a recipient and authenticates the sender signature",async()=>{
    const recipientPrivate=x25519.utils.randomSecretKey();
    const recipientPublic=x25519.getPublicKey(recipientPrivate);
    const senderPrivate=ed25519.utils.randomSecretKey();
    const senderPublic=ed25519.getPublicKey(senderPrivate);
    const fileKey=createTransferFileKey();
    const envelope=await createRecipientEnvelope({
      fileKey,transferId:"transfer-test-02",recipientKeyVersion:1,
      recipientX25519PublicKey:b64(recipientPublic),
      senderEd25519PrivateKey:b64(senderPrivate),
      senderEd25519PublicKey:b64(senderPublic)
    });
    const opened=await openRecipientEnvelope({
      envelope,recipientX25519PrivateKey:b64(recipientPrivate),
      expectedSenderEd25519PublicKey:b64(senderPublic)
    });
    assert.deepEqual(opened,fileKey);
    const forged={...envelope,transferId:"different-transfer"};
    await assert.rejects(()=>openRecipientEnvelope({
      envelope:forged,recipientX25519PrivateKey:b64(recipientPrivate),
      expectedSenderEd25519PublicKey:b64(senderPublic)
    }));
  });
});
