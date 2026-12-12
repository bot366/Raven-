import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { z } from "zod";
import { pool, transaction } from "./db.js";
import { config, isProduction } from "./config.js";
import { createToken, hashToken, hashPassword, verifyPassword, validatePassword, constantTimeEqual } from "./security.js";
import { sendMail, verificationEmail, inviteEmail, resetEmail, adminSetupEmail } from "./mailer.js";

const dummyPasswordHash=hashPassword("RavenDummyPassword123");

const COOKIE=isProduction?"__Host-raven_session":"raven_session";
const emailSchema=z.string().trim().email().max(254).transform(v=>v.toLowerCase());
const tokenSchema=z.string().min(30).max(200);
type AuthUser={id:string;email:string;role:string;plan_id:string;email_verified_at:Date|null;status:string};
declare module "fastify"{interface FastifyRequest{authUser?:AuthUser;sessionId?:string;}}

function setSessionCookie(reply:FastifyReply,token:string){
 reply.setCookie(COOKIE,token,{path:"/",httpOnly:true,secure:isProduction,sameSite:isProduction?"none":"lax",maxAge:config.SESSION_TTL_DAYS*86400});
}
function clearSessionCookie(reply:FastifyReply){reply.clearCookie(COOKIE,{path:"/",httpOnly:true,secure:isProduction,sameSite:isProduction?"none":"lax"});}
function makeLink(path:string,token:string){const base=config.WEB_APP_URL.endsWith("/")?config.WEB_APP_URL.slice(0,-1):config.WEB_APP_URL;return base+path+"?token="+encodeURIComponent(token);}
function generic(){return {message:"If the request can be completed, instructions will be sent to the supplied email address."};}
async function createAuthToken(client:any,userId:string,purpose:string,metadata:object={},hours=24){
 const token=createToken();
 await client.query("INSERT INTO auth_tokens(id,user_id,purpose,token_hash,metadata,expires_at) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5)",[userId,purpose,hashToken(token),metadata,new Date(Date.now()+hours*3600000)]);
 return token;
}
async function authenticate(request:FastifyRequest,reply:FastifyReply){
 const raw=request.cookies[COOKIE];
 if(!raw){reply.code(401).send({error:"unauthorized",message:"Sign in required."});return;}
 const result=await pool.query(
  "SELECT s.id AS session_id,u.id,u.email,u.role,u.plan_id,u.email_verified_at,u.status FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND s.last_seen_at>now()-($2::text||' hours')::interval AND u.status='active'",
  [hashToken(raw),config.SESSION_IDLE_TTL_HOURS]
 );
 const user=(result.rows[0] as (AuthUser&{session_id:string})|undefined);
 if(!user){clearSessionCookie(reply);reply.code(401).send({error:"unauthorized",message:"Sign in required."});return;}
 request.authUser=user;request.sessionId=user.session_id;
 await pool.query("UPDATE sessions SET last_seen_at=now() WHERE id=$1",[user.session_id]);
}
async function requireVerified(request:FastifyRequest,reply:FastifyReply){
 if(!request.authUser?.email_verified_at){return reply.code(403).send({error:"email_not_verified",message:"Verify your email first."});}
}
async function requireSuperAdmin(request:FastifyRequest,reply:FastifyReply){
 if(request.authUser?.role!=="super_admin"){reply.code(403).send({error:"forbidden",message:"Super Administrator access required."});}
}

export function buildServer(){
 const app=Fastify({logger:true,trustProxy:isProduction&&config.TRUST_PROXY?config.TRUST_PROXY:false,bodyLimit:65536});
 app.register(helmet,{contentSecurityPolicy:false});
 app.register(cookie);
 app.register(cors,{origin:config.APP_ORIGIN,credentials:true,methods:["GET","POST","PATCH","DELETE","OPTIONS"]});
 app.register(rateLimit,{global:true,max:120,timeWindow:"1 minute"});
 app.addHook("onRequest",async(request,reply)=>{
  if(["GET","HEAD","OPTIONS"].includes(request.method)||request.url.startsWith("/health"))return;
  if(!request.headers.origin||request.headers.origin!==config.APP_ORIGIN){
   return reply.code(403).send({error:"origin_rejected",message:"Request origin is not allowed."});
  }
 });
 app.get("/health",async()=>({status:"ok"}));

 app.post("/api/v1/auth/register",{config:{rateLimit:{max:5,timeWindow:"15 minutes"}}},async(request,reply)=>{
  const parsed=z.object({inviteToken:tokenSchema,email:emailSchema,password:z.string().min(12).max(128)}).safeParse(request.body);
  if(!parsed.success)return reply.code(400).send({error:"invalid_request",message:parsed.error.issues[0]?.message||"Invalid request."});
  const passwordError=validatePassword(parsed.data.password);
  if(passwordError)return reply.code(400).send({error:"weak_password",message:passwordError});
  const passwordHash=await hashPassword(parsed.data.password);
  let verifyToken="";
  try{
   await transaction(async client=>{
    const invite=await client.query("SELECT id,metadata FROM auth_tokens WHERE token_hash=$1 AND purpose='invite' AND consumed_at IS NULL AND expires_at>now() FOR UPDATE",[hashToken(parsed.data.inviteToken)]);
    if(!invite.rowCount)throw new Error("INVITE_INVALID");
    const inviteEmail=String(invite.rows[0].metadata?.email||"").toLowerCase();
    if(inviteEmail&&inviteEmail!==parsed.data.email)throw new Error("INVITE_INVALID");
    const existing=await client.query("SELECT id FROM users WHERE lower(email)=lower($1)",[parsed.data.email]);
    if(existing.rowCount)throw new Error("INVITE_INVALID");
    const plan=await client.query("SELECT id FROM plans WHERE slug='free' AND is_active=true");
    if(!plan.rowCount)throw new Error("DEFAULT_PLAN_MISSING");
    const user=await client.query("INSERT INTO users(id,email,password_hash,role,plan_id,status) VALUES(gen_random_uuid(),$1,$2,'user',$3,'active') RETURNING id",[parsed.data.email,passwordHash,plan.rows[0].id]);
    verifyToken=await createAuthToken(client,user.rows[0].id,"email_verification",{},24);
    await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE id=$1",[invite.rows[0].id]);
   });
  }catch(error){
   if(error instanceof Error&&error.message==="DEFAULT_PLAN_MISSING")return reply.code(500).send({error:"configuration_error",message:"Default plan is not configured."});
   return reply.code(400).send({error:"invite_invalid",message:"Invitation is invalid, expired, already used, or does not match this email."});
  }
  try{await sendMail(parsed.data.email,"Verify your Raven Works email",verificationEmail(makeLink("/verify-email",verifyToken)));}
  catch(error){request.log.error({error},"Verification email delivery failed; user may request a resend.");}
  return reply.code(201).send({message:"Account created. Check your email for a verification link."});
 });

 app.post("/api/v1/auth/verify-email",{config:{rateLimit:{max:10,timeWindow:"15 minutes"}}},async(request,reply)=>{
  const parsed=z.object({token:tokenSchema}).safeParse(request.body);
  if(!parsed.success)return reply.code(400).send({error:"invalid_request",message:"Invalid verification token."});
  const result=await transaction(async client=>{
   const token=await client.query("SELECT id,user_id FROM auth_tokens WHERE token_hash=$1 AND purpose='email_verification' AND consumed_at IS NULL AND expires_at>now() FOR UPDATE",[hashToken(parsed.data.token)]);
   if(!token.rowCount)return null;
   await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE id=$1",[token.rows[0].id]);
   await client.query("UPDATE users SET email_verified_at=now(),updated_at=now() WHERE id=$1",[token.rows[0].user_id]);
   return true;
  });
  if(!result)return reply.code(400).send({error:"token_invalid",message:"Verification link is invalid or expired."});
  return {message:"Email verified. You can now sign in."};
 });

 app.post("/api/v1/auth/resend-verification",{config:{rateLimit:{max:3,timeWindow:"1 hour"}}},async(request,reply)=>{
  const parsed=z.object({email:emailSchema}).safeParse(request.body);
  if(parsed.success){
   const user=await pool.query("SELECT id,email_verified_at FROM users WHERE email=$1 AND status='active'",[parsed.data.email]);
   if(user.rowCount&&!user.rows[0].email_verified_at){
    const token=await transaction(async client=>{
     await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[user.rows[0].id]);
     await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE user_id=$1 AND purpose='email_verification' AND consumed_at IS NULL",[user.rows[0].id]);
     return createAuthToken(client,user.rows[0].id,"email_verification",{},24);
    });
    await sendMail(parsed.data.email,"Verify your Raven Works email",verificationEmail(makeLink("/verify-email",token))).catch(error=>request.log.error({error},"Verification resend failed"));
   }
  }
  return generic();
 });

 app.post("/api/v1/auth/login",{config:{rateLimit:{max:8,timeWindow:"15 minutes"}}},async(request,reply)=>{
  const parsed=z.object({email:emailSchema,password:z.string().min(1).max(128)}).safeParse(request.body);
  if(!parsed.success)return reply.code(400).send({error:"invalid_request",message:"Email and password are required."});
  const result=await pool.query("SELECT id,email,password_hash,role,plan_id,email_verified_at,status FROM users WHERE email=$1",[parsed.data.email]);
  const user=result.rows[0];
  const passwordHash=user?user.password_hash:await dummyPasswordHash;
  const valid=await verifyPassword(passwordHash,parsed.data.password);
  if(!user||!valid||user.status!=="active")return reply.code(401).send({error:"invalid_credentials",message:"Email or password is incorrect."});
  if(!user.email_verified_at)return reply.code(403).send({error:"email_not_verified",message:"Verify your email before signing in."});
  const token=createToken(),expires=new Date(Date.now()+config.SESSION_TTL_DAYS*86400000);
  await pool.query("INSERT INTO sessions(id,user_id,token_hash,expires_at,last_seen_at) VALUES(gen_random_uuid(),$1,$2,$3,now())",[user.id,hashToken(token),expires]);
  setSessionCookie(reply,token);
  return {user:{id:user.id,email:user.email,role:user.role,planId:user.plan_id}};
 });

 app.post("/api/v1/auth/logout",{preHandler:authenticate},async(request,reply)=>{
  await pool.query("UPDATE sessions SET revoked_at=now() WHERE id=$1",[request.sessionId]);
  clearSessionCookie(reply);return {message:"Signed out."};
 });
 app.post("/api/v1/auth/logout-all",{preHandler:authenticate},async(request,reply)=>{
  await pool.query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",[request.authUser!.id]);
  clearSessionCookie(reply);return {message:"All sessions signed out."};
 });
 app.get("/api/v1/auth/me",{preHandler:authenticate},async request=>({
  user:{id:request.authUser!.id,email:request.authUser!.email,role:request.authUser!.role,planId:request.authUser!.plan_id,emailVerified:!!request.authUser!.email_verified_at}
 }));

 app.post("/api/v1/auth/forgot-password",{config:{rateLimit:{max:3,timeWindow:"1 hour"}}},async(request,reply)=>{
  const parsed=z.object({email:emailSchema}).safeParse(request.body);
  if(parsed.success){
   const user=await pool.query("SELECT id FROM users WHERE email=$1 AND status='active' AND email_verified_at IS NOT NULL",[parsed.data.email]);
   if(user.rowCount){
    const token=await transaction(async client=>{
     await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[user.rows[0].id]);
     await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE user_id=$1 AND purpose='password_reset' AND consumed_at IS NULL",[user.rows[0].id]);
     return createAuthToken(client,user.rows[0].id,"password_reset",{},1);
    });
    await sendMail(parsed.data.email,"Reset your Raven Works password",resetEmail(makeLink("/reset-password",token))).catch(error=>request.log.error({error},"Password reset email failed"));
   }
  }
  return generic();
 });
 app.post("/api/v1/auth/reset-password",{config:{rateLimit:{max:5,timeWindow:"15 minutes"}}},async(request,reply)=>{
  const parsed=z.object({token:tokenSchema,password:z.string().min(12).max(128)}).safeParse(request.body);
  if(!parsed.success)return reply.code(400).send({error:"invalid_request",message:"A valid token and password are required."});
  const passwordError=validatePassword(parsed.data.password);
  if(passwordError)return reply.code(400).send({error:"weak_password",message:passwordError});
  const passwordHash=await hashPassword(parsed.data.password);
  const changed=await transaction(async client=>{
   const t=await client.query("SELECT id,user_id FROM auth_tokens WHERE token_hash=$1 AND purpose='password_reset' AND consumed_at IS NULL AND expires_at>now() FOR UPDATE",[hashToken(parsed.data.token)]);
   if(!t.rowCount)return false;
   await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE id=$1",[t.rows[0].id]);
   await client.query("UPDATE users SET password_hash=$1,updated_at=now() WHERE id=$2",[passwordHash,t.rows[0].user_id]);
   await client.query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",[t.rows[0].user_id]);
   return true;
  });
  if(!changed)return reply.code(400).send({error:"token_invalid",message:"Reset link is invalid or expired."});
  return {message:"Password changed. Sign in again. This does not recover encryption keys."};
 });

 app.post("/api/v1/admin/bootstrap",{config:{rateLimit:{max:3,timeWindow:"1 hour"}}},async(request,reply)=>{
  const parsed=z.object({secret:z.string().min(24).max(512)}).safeParse(request.body);
  if(!parsed.success||!config.RAVEN_ADMIN_EMAIL||!config.RAVEN_ADMIN_BOOTSTRAP_SECRET||!constantTimeEqual(parsed.data.secret,config.RAVEN_ADMIN_BOOTSTRAP_SECRET))
   return reply.code(403).send({error:"bootstrap_unavailable",message:"Bootstrap is unavailable."});
  let token="";
  let state:"created"|"pending"|"completed"|"email_mismatch"="created";
  try{
   state=await transaction(async client=>{
    await client.query("SELECT pg_advisory_xact_lock(hashtext('raven-admin-bootstrap'))");
    const existing=await client.query("SELECT id,role,email FROM users WHERE role IN ('super_admin','pending_admin') LIMIT 1 FOR UPDATE");
    if(existing.rowCount&&existing.rows[0].role==="super_admin")return "completed";
    if(existing.rowCount&&existing.rows[0].role==="pending_admin"){
     if(String(existing.rows[0].email).toLowerCase()!==config.RAVEN_ADMIN_EMAIL.toLowerCase())return "email_mismatch";
     await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE user_id=$1 AND purpose='admin_bootstrap' AND consumed_at IS NULL",[existing.rows[0].id]);
     token=await createAuthToken(client,existing.rows[0].id,"admin_bootstrap",{},1);
     return "pending";
    }
    const found=await client.query("SELECT id FROM users WHERE lower(email)=lower($1)",[config.RAVEN_ADMIN_EMAIL]);
    if(found.rowCount)throw new Error("ADMIN_EMAIL_EXISTS");
    const plan=await client.query("SELECT id FROM plans WHERE slug='free' AND is_active=true");
    if(!plan.rowCount)throw new Error("DEFAULT_PLAN_MISSING");
    const user=await client.query("INSERT INTO users(id,email,password_hash,role,plan_id,status) VALUES(gen_random_uuid(),$1,'!pending!','pending_admin',$2,'active') RETURNING id",[config.RAVEN_ADMIN_EMAIL,plan.rows[0].id]);
    token=await createAuthToken(client,user.rows[0].id,"admin_bootstrap",{},1);
    return "created";
   });
  }catch(error){
   request.log.error({error},"Admin bootstrap could not start");
   return reply.code(409).send({error:"bootstrap_unavailable",message:"Bootstrap could not be completed. Check server configuration."});
  }
  if(state==="completed")return reply.code(409).send({error:"bootstrap_completed",message:"Initial administrator already exists."});
  if(state==="email_mismatch")return reply.code(409).send({error:"bootstrap_email_mismatch",message:"The pending administrator email does not match the configured bootstrap email. Contact the operator to resolve the setup safely."});
  try{await sendMail(config.RAVEN_ADMIN_EMAIL,"Set up your Raven Works administrator account",adminSetupEmail(makeLink("/admin/setup",token)));}
  catch(error){
   request.log.error({error},"Administrator setup email failed; retry bootstrap to issue a fresh link.");
   return reply.code(503).send({error:"email_unavailable",message:"Setup email could not be sent. Retry bootstrap shortly."});
  }
  return reply.code(202).send({message:"Setup instructions were sent to the configured administrator email."});
 });
 
 app.post("/api/v1/admin/bootstrap/complete",{config:{rateLimit:{max:5,timeWindow:"15 minutes"}}},async(request,reply)=>{
  const parsed=z.object({token:tokenSchema,password:z.string().min(12).max(128)}).safeParse(request.body);
  if(!parsed.success)return reply.code(400).send({error:"invalid_request",message:"A valid setup token and password are required."});
  const passwordError=validatePassword(parsed.data.password);
  if(passwordError)return reply.code(400).send({error:"weak_password",message:passwordError});
  const passwordHash=await hashPassword(parsed.data.password);
  const user=await transaction(async client=>{
   const t=await client.query("SELECT id,user_id FROM auth_tokens WHERE token_hash=$1 AND purpose='admin_bootstrap' AND consumed_at IS NULL AND expires_at>now() FOR UPDATE",[hashToken(parsed.data.token)]);
   if(!t.rowCount)return null;
   await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE id=$1",[t.rows[0].id]);
   const u=await client.query("UPDATE users SET password_hash=$1,role='super_admin',email_verified_at=now(),updated_at=now() WHERE id=$2 AND role='pending_admin' RETURNING id,email,role",[passwordHash,t.rows[0].user_id]);
   return u.rows[0]||null;
  });
  if(!user)return reply.code(400).send({error:"token_invalid",message:"Setup link is invalid or expired."});
  return {message:"Administrator account created. You can now sign in.",email:user.email};
 });

 app.post("/api/v1/admin/invites",{preHandler:[authenticate,requireVerified,requireSuperAdmin],config:{rateLimit:{max:10,timeWindow:"1 hour"}}},async(request,reply)=>{
  const parsed=z.object({email:emailSchema}).safeParse(request.body);
  if(!parsed.success)return reply.code(400).send({error:"invalid_request",message:"A valid email is required."});
  const exists=await pool.query("SELECT id FROM users WHERE email=$1",[parsed.data.email]);
  if(exists.rowCount)return reply.code(409).send({error:"account_exists",message:"An account already exists for this email."});
  const token=await transaction(async client=>{
   await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[request.authUser!.id]);
   await client.query("UPDATE auth_tokens SET consumed_at=now() WHERE user_id=$1 AND purpose='invite' AND metadata->>'email'=$2 AND consumed_at IS NULL",[request.authUser!.id,parsed.data.email]);
   return createAuthToken(client,request.authUser!.id,"invite",{email:parsed.data.email},168);
  });
  try{await sendMail(parsed.data.email,"Your Raven Works invitation",inviteEmail(makeLink("/register",token)));}
  catch(error){
   request.log.error({error},"Invitation email delivery failed");
   await pool.query("UPDATE auth_tokens SET consumed_at=now() WHERE token_hash=$1 AND purpose='invite'",[hashToken(token)]);
   return reply.code(503).send({error:"email_unavailable",message:"Invitation email could not be sent. Retry issuing the invitation."});
  }
  await pool.query("INSERT INTO admin_audit_logs(id,actor_user_id,action,target_type,target_id,metadata) VALUES(gen_random_uuid(),$1,'invite.created','email',NULL,$2)",[request.authUser!.id,{email:parsed.data.email}]);
  return reply.code(201).send({message:"Invitation sent."});
 });

 app.setErrorHandler((error,request,reply)=>{
  request.log.error({error},"Request failed");
  if(!reply.sent)reply.code(500).send({error:"internal_error",message:"An unexpected error occurred."});
 });
 return app;
}

if(process.env.NODE_ENV!=="test"){
 const app=buildServer();
 app.listen({port:config.PORT,host:"0.0.0.0"}).catch(error=>{app.log.error(error);process.exit(1);});
}
