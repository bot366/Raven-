import test from "node:test";
import assert from "node:assert/strict";
import { createToken,hashToken,constantTimeEqual,validatePassword } from "../src/security.js";
test("session and action tokens are URL-safe random values",()=>{
 const token=createToken();assert.ok(token.length>=40);assert.match(token,/^[A-Za-z0-9_-]+$/);assert.notEqual(hashToken(token),token);
});
test("token hashing is deterministic",()=>{assert.equal(hashToken("sample"),hashToken("sample"));assert.notEqual(hashToken("sample"),hashToken("other"));});
test("constant time comparison handles equal and unequal strings",()=>{assert.equal(constantTimeEqual("same","same"),true);assert.equal(constantTimeEqual("same","different"),false);});
test("password policy requires length and character variety",()=>{
 assert.ok(validatePassword("short"));assert.ok(validatePassword("alllowercaseletters"));assert.equal(validatePassword("GoodPassword123"),null);
});
