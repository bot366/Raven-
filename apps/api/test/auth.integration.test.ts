import test from "node:test";
import assert from "node:assert/strict";

test("Stage 1a end-to-end authentication flow", {skip:process.env.RUN_DB_TESTS!=="true"}, async()=>{
 const {buildServer}=await import("../src/server.js");
 const {pool}=await import("../src/db.js");
 const {config}=await import("../src/config.js");
 const app=buildServer();
 const previews:any[]=[];
 const originalInfo=console.info;
 console.info=(...args:any[])=>{if(args[0]==="[mail:development-preview]")previews.push(args[1]);};
 const headers={origin:config.APP_ORIGIN};
 const call=async(method:string,url:string,payload?:unknown,cookie?:string)=>{
  return app.inject({method:method as any,url,headers:{...headers,...(cookie?{cookie}:{})},payload});
 };
 const takeToken=()=>{
  const item=previews.at(-1);
  assert.ok(item?.html,"Expected development email preview.");
  const href=String(item.html).match(/href="([^"]+)"/)?.[1];
  assert.ok(href,"Expected action link in email preview.");
  const token=new URL(href).searchParams.get("token");
  assert.ok(token,"Expected one-time token in action link.");
  return token;
 };
 try{
  await app.ready();
  await pool.query("TRUNCATE admin_audit_logs,auth_tokens,sessions,users RESTART IDENTITY CASCADE");
  const bootstrap=await call("POST","/api/v1/admin/bootstrap",{secret:process.env.RAVEN_ADMIN_BOOTSTRAP_SECRET});
  assert.equal(bootstrap.statusCode,202);
  const adminSetupToken=takeToken();
  const setup=await call("POST","/api/v1/admin/bootstrap/complete",{token:adminSetupToken,password:"RavenAdminPass123"});
  assert.equal(setup.statusCode,200);
  const adminLogin=await call("POST","/api/v1/auth/login",{email:process.env.RAVEN_ADMIN_EMAIL,password:"RavenAdminPass123"});
  assert.equal(adminLogin.statusCode,200);
  const adminCookie=String(adminLogin.headers["set-cookie"]).split(";")[0];
  const invite=await call("POST","/api/v1/admin/invites",{email:"tester@example.com"},adminCookie);
  assert.equal(invite.statusCode,201);
  const inviteToken=takeToken();
  const registration=await call("POST","/api/v1/auth/register",{inviteToken,email:"tester@example.com",password:"RavenUserPass123"});
  assert.equal(registration.statusCode,201);
  const verificationToken=takeToken();
  const verified=await call("POST","/api/v1/auth/verify-email",{token:verificationToken});
  assert.equal(verified.statusCode,200);
  const login=await call("POST","/api/v1/auth/login",{email:"tester@example.com",password:"RavenUserPass123"});
  assert.equal(login.statusCode,200);
  const userCookie=String(login.headers["set-cookie"]).split(";")[0];
  const me=await call("GET","/api/v1/auth/me",undefined,userCookie);
  assert.equal(me.statusCode,200);
  assert.equal(me.json().user.email,"tester@example.com");
  const forgot=await call("POST","/api/v1/auth/forgot-password",{email:"tester@example.com"});
  assert.equal(forgot.statusCode,200);
  const resetToken=takeToken();
  const reset=await call("POST","/api/v1/auth/reset-password",{token:resetToken,password:"RavenNewPass456"});
  assert.equal(reset.statusCode,200);
  const oldLogin=await call("POST","/api/v1/auth/login",{email:"tester@example.com",password:"RavenUserPass123"});
  assert.equal(oldLogin.statusCode,401);
  const newLogin=await call("POST","/api/v1/auth/login",{email:"tester@example.com",password:"RavenNewPass456"});
  assert.equal(newLogin.statusCode,200);
  const newCookie=String(newLogin.headers["set-cookie"]).split(";")[0];
  const logoutAll=await call("POST","/api/v1/auth/logout-all",{},newCookie);
  assert.equal(logoutAll.statusCode,200);
  const afterLogout=await call("GET","/api/v1/auth/me",undefined,newCookie);
  assert.equal(afterLogout.statusCode,401);
  const badOrigin=await app.inject({method:"POST",url:"/api/v1/auth/login",headers:{origin:"https://attacker.example"},payload:{email:"tester@example.com",password:"RavenNewPass456"}});
  assert.equal(badOrigin.statusCode,403);
 }finally{
  console.info=originalInfo;
  await app.close();
  await pool.end();
 }
});
