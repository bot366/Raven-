import { config,isProduction } from "./config.js";
export async function sendMail(to:string,subject:string,html:string):Promise<void>{
 if(!config.RESEND_API_KEY){if(isProduction)throw new Error("RESEND_API_KEY is required in production.");console.info("[mail:development-preview]",{to,subject,html});return;}
 const response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+config.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:config.MAIL_FROM,to:[to],subject,html})});
 if(!response.ok)throw new Error("Email provider rejected message ("+response.status+"): "+(await response.text()).slice(0,300));
}
export const verificationEmail=(url:string)=>'<p>Verify your Raven Works email address.</p><p><a href="'+url+'">Verify email</a></p><p>This link expires soon and can only be used once.</p>';
export const inviteEmail=(url:string)=>'<p>You have been invited to create a Raven Works account.</p><p><a href="'+url+'">Accept invitation</a></p><p>This invitation expires in 7 days.</p>';
export const resetEmail=(url:string)=>'<p>A password reset was requested.</p><p><a href="'+url+'">Reset password</a></p><p>This does not recover encryption keys.</p>';
