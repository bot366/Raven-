import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV ||= "test";
process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:5432/raven_test";
process.env.APP_ORIGIN ||= "http://localhost:5173";
process.env.WEB_APP_URL ||= "http://localhost:5173";

const {verificationEmail,inviteEmail,resetEmail,adminSetupEmail}=await import("../src/mailer.js");

test("verification email contains a working action link and expiry notice",()=>{
 const html=verificationEmail("https://raven.example/verify-email?token=abc123");
 assert.match(html,/Verify email/);
 assert.match(html,/token=abc123/);
 assert.match(html,/24 hours/);
});

test("email action URLs are HTML escaped before being placed in links",()=>{
 const html=verificationEmail("https://raven.example/verify?token=a&next=<script>");
 assert.match(html,/token=a&amp;next=&lt;script&gt;/);
 assert.doesNotMatch(html,/<script>/);
});

test("all account email templates have branded content and action links",()=>{
 for(const [html,label] of [
  [inviteEmail("https://raven.example/register?token=invite"),"Accept invitation"],
  [resetEmail("https://raven.example/reset-password?token=reset"),"Reset password"],
  [adminSetupEmail("https://raven.example/admin/setup?token=admin"),"Set administrator password"]
 ]){
  assert.match(html,/RAVEN WORKS/);
  assert.match(html,new RegExp(label));
  assert.match(html,/https:\/\/raven\.example/);
 }
});
