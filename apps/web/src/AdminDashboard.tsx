import { useCallback, useEffect, useState } from "react";

const API=(import.meta as any).env.VITE_API_BASE_URL ?? ((import.meta as any).env.DEV ? "http://localhost:4000" : "");
type Props={role:string};
const formatBytes=(value:number)=>value<1024?value+" B":value<1024*1024?(value/1024).toFixed(1)+" KB":value<1024*1024*1024?(value/1024/1024).toFixed(1)+" MB":(value/1024/1024/1024).toFixed(2)+" GB";

async function request(path:string,body?:unknown){
  const response=await fetch(API+path,{method:body===undefined?"GET":"POST",credentials:"include",headers:body===undefined?undefined:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json().catch(()=>({message:"Unexpected server response."}));
  if(!response.ok)throw new Error(data.message||"Admin request failed.");
  return data;
}

export default function AdminDashboard({role}:Props){
  const [overview,setOverview]=useState<any>(null);
  const [users,setUsers]=useState<any[]>([]);
  const [audit,setAudit]=useState<any[]>([]);
  const [error,setError]=useState("");
  const [busyUser,setBusyUser]=useState("");
  const [loading,setLoading]=useState(true);
  const isSuper=role==="super_admin";

  const refresh=useCallback(async()=>{
    setError("");
    const [summary,userData]=await Promise.all([request("/api/v1/admin/overview"),request("/api/v1/admin/users?limit=50")]);
    setOverview(summary);setUsers(userData.users||[]);
    if(isSuper){const logs=await request("/api/v1/admin/audit");setAudit(logs.entries||[]);}
  },[isSuper]);

  useEffect(()=>{refresh().catch(e=>setError(e.message)).finally(()=>setLoading(false));},[refresh]);

  async function changeStatus(user:any){
    const status=user.status==="suspended"?"active":"suspended";
    if(!window.confirm((status==="suspended"?"Suspend":"Reactivate")+" @"+(user.username||user.email)+"?"))return;
    setBusyUser(user.id);setError("");
    try{await request("/api/v1/admin/users/"+user.id+"/status",{status});await refresh();}
    catch(e){setError((e as Error).message);}
    finally{setBusyUser("");}
  }

  return <section className="workspace-section admin-dashboard">
    <div className="section-title"><div><p className="eyebrow">RAVEN CONTROL</p><h2>Administration</h2></div><button className="link" onClick={()=>refresh().catch(e=>setError(e.message))}>Refresh</button></div>
    {loading?<p className="muted">Loading administration data…</p>:overview&&<>
      <div className="admin-stats">
        <div><span>Users</span><b>{overview.users.total}</b><small>{overview.users.active} active · {overview.users.suspended} suspended</small></div>
        <div><span>Transfers</span><b>{overview.transfers.total}</b><small>{overview.transfers.uploading} uploading · {overview.transfers.ready} ready</small></div>
        <div><span>Stored</span><b>{formatBytes(overview.storage.committedBytes)}</b><small>{formatBytes(overview.storage.reservedBytes)} reserved</small></div>
        <div><span>Failed cleanup jobs</span><b>{overview.failedCleanupJobs}</b><small>Require investigation</small></div>
      </div>
      <div className="section-title"><h3>Recent accounts</h3></div>
      {users.map(user=><div className="transfer-row" key={user.id}>
        <div><b>{user.username?"@"+user.username:user.email}</b><span>{user.email} · {user.plan_name} · {user.role}</span><small>{user.status} · joined {new Date(user.created_at).toLocaleDateString()}</small></div>
        {isSuper&&user.role!=="super_admin"&&<button className="secondary compact" disabled={busyUser===user.id} onClick={()=>changeStatus(user)}>{busyUser===user.id?"Saving…":user.status==="suspended"?"Reactivate":"Suspend"}</button>}
      </div>)}
      {isSuper&&<><div className="section-title"><h3>Recent admin audit</h3></div>
        {audit.length===0?<p className="hint">No administrator actions recorded yet.</p>:audit.map(entry=><div className="transfer-row" key={entry.id}><div><b>{entry.action}</b><span>By {entry.actor_username||"Former account"} · {entry.target_type||"system"} {entry.target_id||""}</span><small>{new Date(entry.created_at).toLocaleString()}</small></div></div>)}
      </>}
    </>}
    {error&&<p className="error">{error}</p>}
    <p className="hint">Support Administrators can review account and service status. Only the Super Administrator can suspend/reactivate accounts and inspect the append-only audit log. Super Administrator accounts are protected from this action.</p>
  </section>;
}
