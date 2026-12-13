import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ed25519 } from "@noble/curves/ed25519";
import {
  createEncryptionIdentity, unlockWithPassword, unlockWithRecoveryPhrase,
  createPasswordWrapper, verifyPrivateBundle, signWrapperUpdateChallenge
} from "../../web/src/crypto.ts";

describe("Raven encryption identity and recovery",()=>{
  it("supports password unlock, recovery unlock and safe password rewrapping",async()=>{
    const created=await createEncryptionIdentity("correct horse battery staple 2026");
    const fromPassword=await unlockWithPassword("correct horse battery staple 2026",created.payload.passwordWrapper);
    verifyPrivateBundle(fromPassword,created.payload.keyAgreementPublicKey,created.payload.signingPublicKey);
    const fromRecovery=await unlockWithRecoveryPhrase(created.recoveryPhrase,created.payload.recoveryWrapper);
    verifyPrivateBundle(fromRecovery,created.payload.keyAgreementPublicKey,created.payload.signingPublicKey);
    const replacement=await createPasswordWrapper(fromRecovery,"a different secure passphrase 2026");
    const reopened=await unlockWithPassword("a different secure passphrase 2026",replacement);
    verifyPrivateBundle(reopened,created.payload.keyAgreementPublicKey,created.payload.signingPublicKey);
    await assert.rejects(()=>unlockWithPassword("wrong password",replacement));
  });
  it("signs a one-time wrapper-update challenge with the identity signing key",async()=>{
    const created=await createEncryptionIdentity("correct horse battery staple 2026");
    const signature=signWrapperUpdateChallenge(created.privateBundle,"test-challenge-token-12345678901234567890");
    const message=new TextEncoder().encode("RAVEN-KEY-WRAPPER-UPDATE-v1\\n"+"test-challenge-token-12345678901234567890");
    assert.equal(ed25519.verify(Buffer.from(signature,"base64"),message,Buffer.from(created.payload.signingPublicKey,"base64")),true);
  });
});
