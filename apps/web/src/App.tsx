import {useEffect,useState} from "react";
const API=(import.meta as any).env.VITE_API_BASE_URL||"http://localhost:4000";
type User={id:string;email:string;role:string;planId:string;emailVerified:boolean};
type Mode="login"|"register"|"forgot"|"verify"|"resend"|"reset"|"admin-setup";
async function request(path:string,body?:unknown){
 const response=await fetch(API+path,{method:body===undefined?"GET":"POST",credentials:"include",headers:body===undefined?undefined:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json().catch(()=>({message:"Unexpected server response."}));
 if(!response.ok){const error=new Error(data.message||"Request failed.");(error as any).code=data.error;throw error;}
 return data;
}
export default function App(){
 const params=new URLSearchParams(location.search),token=params.get("token")||"";
 const initialMode:Mode=location.pathname.includes("admin")?"admin-setup":location.pathname.includes("reset")?"reset":location.pathname.includes("register")?"register":token?"verify":"login";
 const [mode,setMode]=useState<Mode>(initialMode),[user,setUser]=useState<User|null>(null);
 const [email,setEmail]=useState(""),[password,setPassword]=useState(""),[inviteToken,setInviteToken]=useState(token);
 const [notice,setNotice]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 useEffect(()=>{request("/api/v1/auth/me").then(d=>setUser(d.user)).catch(()=>{});},[]);
 async function submit(e:React.FormEvent){
  e.preventDefault();setBusy(true);setError("");setNotice("");
  try{
   if(mode==="login"){const d=await request("/api/v1/auth/login",{email,password});setUser(d.user);setNotice("Signed in successfully.");}
   else if(mode==="register"){const d=await request("/api/v1/auth/register",{email,password,inviteToken});setNotice(d.message);setMode("resend");}
   else if(mode==="forgot"){const d=await request("/api/v1/auth/forgot-password",{email});setNotice(d.message);}
   else if(mode==="resend"){const d=await request("/api/v1/auth/resend-verification",{email});setNotice(d.message);}
   else if(mode==="verify"){const d=await request("/api/v1/auth/verify-email",{token});setNotice(d.message);setMode("login");}
   else {const path=mode==="reset"?"/api/v1/auth/reset-password":"/api/v1/admin/bootstrap/complete";const d=await request(path,{token,password});setNotice(d.message);setMode("login");}
  }catch(err){const failure=err as Error&{code?:string};setError(failure.message||"Something went wrong.");if(failure.code==="email_not_verified")setMode("resend");}
  finally{setBusy(false);}
 }
 async function logout(){try{await request("/api/v1/auth/logout",{});}catch{}setUser(null);setNotice("Signed out.");}
 const title=mode==="login"?"Welcome back":mode==="register"?"Create your account":mode==="forgot"?"Reset your password":mode==="verify"?"Verify your email":mode==="resend"?"Resend verification email":mode==="reset"?"Choose a new password":"Set up administrator";
 return <main className="shell">
  <header><div className="mark">R</div><div><strong>RAVEN WORKS</strong><span>Secure file transfer</span></div></header>
  <section className="panel">
   {user?<><p className="eyebrow">ACCOUNT</p><h1>You’re signed in.</h1><p className="muted">{user.email}</p><div className="details"><span>Role</span><b>{user.role}</b><span>Plan</span><b>{user.planId}</b></div><button onClick={logout}>Sign out</button></>:
   <><p className="eyebrow">RAVEN WORKS / ACCOUNT</p><h1>{title}</h1><p className="muted">{mode==="register"?"Use the invitation link sent to your email.":mode==="login"?"Sign in to manage your transfers.":mode==="resend"?"Enter the address you registered with. If verification is still pending, we’ll send a fresh link.": "Follow the instructions to secure your account."}</p>
    <form onSubmit={submit}>
     {(mode==="login"||mode==="register"||mode==="forgot"||mode==="resend")&&<label>Email address<input type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} required/></label>}
     {(mode==="login"||mode==="register"||mode==="reset"||mode==="admin-setup")&&<label>{mode==="login"?"Password":"Create password"}<input type="password" autoComplete={mode==="login"?"current-password":"new-password"} value={password} onChange={e=>setPassword(e.target.value)} minLength={12} required/></label>}
     {mode==="register"&&<label>Invitation token<input value={inviteToken} onChange={e=>setInviteToken(e.target.value)} required/></label>}
     {mode==="verify"&&<p className="muted">Continue to verify the email address associated with this one-time link.</p>}
     {(mode==="reset"||mode==="admin-setup")&&<p className="muted">Use at least 12 characters, including uppercase, lowercase and a number.</p>}
     <button disabled={busy}>{busy?"Please wait…":mode==="login"?"Sign in":mode==="register"?"Create account":mode==="forgot"?"Send reset link":mode==="verify"?"Verify email":mode==="resend"?"Resend verification email":mode==="reset"?"Change password":"Complete setup"}</button>
    </form>
    {mode==="login"&&<nav><button className="link" onClick={()=>setMode("forgot")}>Forgot password?</button><button className="link" onClick={()=>setMode("register")}>Have an invitation?</button></nav>}
    {mode!=="login"&&mode!=="verify"&&<button className="link" onClick={()=>{setError("");setNotice("");setMode("login");}}>Back to sign in</button>}
   </>}
   {notice&&<p className="notice">{notice}</p>}{error&&<p className="error">{error}</p>}
  </section>
  <footer>Account login is separate from encryption unlock. Encryption keys are not created in this stage.</footer>
 </main>;
}
