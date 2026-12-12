import { config,isProduction } from "./config.js";

type EmailKind="verification"|"invitation"|"password-reset"|"admin-setup";
const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]!));
function emailLayout(title:string,body:string,actionLabel:string,url:string,expiry:string){
 const safeUrl=escapeHtml(url);
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f4f5f7;color:#17191d;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:36px 12px"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border:1px solid #e5e7eb;border-radius:12px"><tr><td style="padding:32px"><p style="margin:0 0 24px;font-size:13px;font-weight:bold;letter-spacing:2px">RAVEN WORKS</p><h1 style="font-size:23px;margin:0 0 16px">${escapeHtml(title)}</h1><p style="font-size:15px;line-height:1.6;color:#454a54">${body}</p><p style="margin:28px 0"><a href="${safeUrl}" style="display:inline-block;background:#17191d;color:#fff;text-decoration:none;padding:13px 20px;border-radius:7px;font-weight:bold">${escapeHtml(actionLabel)}</a></p><p style="font-size:13px;line-height:1.5;color:#68707d">${escapeHtml(expiry)} If you did not request this, you can ignore this email.</p><p style="font-size:12px;line-height:1.5;color:#8a9099;word-break:break-all">If the button does not work, copy this link into your browser:<br>${safeUrl}</p></td></tr></table><p style="font-size:11px;color:#8a9099;margin:18px 0">Raven Works · Secure file transfer</p></td></tr></table></body></html>`;
}
export async function sendMail(to:string,subject:string,html:string):Promise<void>{
 if(!config.RESEND_API_KEY){
  if(isProduction)throw new Error("RESEND_API_KEY is required in production.");
  console.info("[mail:development-preview]",{to,subject,html});
  return;
 }
 let response:Response;
 try{
  response=await fetch("https://api.resend.com/emails",{
   method:"POST",
   headers:{Authorization:"Bearer "+config.RESEND_API_KEY,"Content-Type":"application/json"},
   body:JSON.stringify({from:config.MAIL_FROM,to:[to],subject,html}),
   signal:AbortSignal.timeout(10_000)
  });
 }catch(error){
  throw new Error(error instanceof Error&&error.name==="TimeoutError"?"Email provider request timed out.":"Email provider could not be reached.");
 }
 if(!response.ok)throw new Error("Email provider rejected the message (HTTP "+response.status+").");
}
export const verificationEmail=(url:string)=>emailLayout("Verify your email address","Confirm this address to activate your Raven Works account. Your account login is separate from your future encryption unlock.","Verify email",url,"This link expires in 24 hours.");
export const inviteEmail=(url:string)=>emailLayout("You are invited","An administrator has invited you to create a Raven Works account. The invitation is linked to the email address that received this message.","Accept invitation",url,"This invitation expires in 7 days.");
export const resetEmail=(url:string)=>emailLayout("Reset your password","We received a request to reset your Raven Works account password. This does not recover or change your encryption keys.","Reset password",url,"This link expires in 1 hour.");
export const adminSetupEmail=(url:string)=>emailLayout("Set up your administrator account","Complete the initial Raven Works administrator setup by choosing a strong account password.","Set administrator password",url,"This one-time link expires in 1 hour.");
