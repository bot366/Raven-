import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root=await mkdtemp(path.join(tmpdir(),"raven-storage-test-"));
process.env.STORAGE_DRIVER="local";
process.env.LOCAL_STORAGE_DIR=root;
const storage=await import("../src/storage.js");
after(async()=>{await rm(root,{recursive:true,force:true});});

describe("local persistent-disk storage adapter",()=>{
  it("verifies ciphertext before promoting it to an accepted object",async()=>{
    const bytes=randomBytes(4096);
    const digest=createHash("sha256").update(bytes).digest("hex");
    await storage.storeLocalAttempt("raven/test/chunk-attempt",bytes);
    const result=await storage.verifyAndPromote("raven/test/chunk-attempt","raven/test/chunk-accepted",bytes.byteLength,digest);
    assert.equal(result.size,bytes.byteLength);
    assert.equal(result.sha256,digest);
    assert.deepEqual(await storage.readLocalObject("raven/test/chunk-accepted"),bytes);
    await assert.rejects(()=>storage.readLocalObject("raven/test/chunk-attempt"));
  });

  it("rejects path traversal object keys",async()=>{
    await assert.rejects(()=>storage.storeLocalAttempt("../outside",Buffer.from("no")));
  });

  it("rejects a ciphertext digest mismatch without promotion",async()=>{
    await storage.storeLocalAttempt("raven/test/bad-attempt",Buffer.from("ciphertext"));
    await assert.rejects(()=>storage.verifyAndPromote("raven/test/bad-attempt","raven/test/bad-accepted",10,"0".repeat(64)));
    await assert.rejects(()=>storage.readLocalObject("raven/test/bad-accepted"));
  });
});
