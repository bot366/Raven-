import { useCallback, useEffect, useRef, useState } from "react";
import {
  createTransferFileKey, encryptTransferChunk, decryptTransferChunk,
  createRecipientEnvelope, openRecipientEnvelope, wrapTransferFileKey, unwrapTransferFileKey, createGuestRecipientKeys, createGuestAccessToken, type KeyEnvelope
} from "./transfer-crypto";
import type { PrivateBundle } from "./crypto";
import { listCheckpoints, saveCheckpoint, deleteCheckpoint, type TransferCheckpoint } from "./transfer-checkpoints";

const API=(import.meta as any).env.VITE_API_BASE_URL ?? ((import.meta as any).env.DEV ? "http://localhost:4000" : "");
const CHUNK_SIZE=8*1024*1024;
const MAX_FILE=500*1024*1024;

type UserKey={userId:string;username:string;keyVersion:number;keyAgreementPublicKey:string;signingPublicKey:string;fingerprint:string};
type InboxItem={id:string;file_name:string;declared_size_bytes:string;encrypted_size_bytes:string;chunk_count:number;state:string;sender_username:string;sender_fingerprint:string;created_at:string};
type NotificationItem={id:string;notification_type:string;payload:Record<string,unknown>;read_at:string|null;created_at:string};
type Manifest={
  transfer:{id:string;fileName:string;declaredSizeBytes:number;encryptedSizeBytes:number;chunkCount:number;state:string;expiresAt:string|null};
  sender:{userId:string;username:string;keyVersion:number;signingPublicKey:string;fingerprint:string};
  envelope:KeyEnvelope;
  chunks:{chunk_index:number;plaintext_size_bytes:number;ciphertext_size_bytes:number|null;ciphertext_sha256:string|null;nonce:string|null;state:string}[];
  trusted:boolean;
};

async function api(path:string,body?:unknown,headers:Record<string,string>={}) {
  const response=await fetch(API+path,{
    method:body===undefined?"GET":"POST",credentials:"include",
    headers:body===undefined?headers:{"Content-Type":"application/json",...headers},
    body:body===undefined?undefined:JSON.stringify(body)
  });
  const data=await response.json().catch(()=>({message:"Unexpected server response."}));
  if(!response.ok)throw new Error(data.message||"Raven request failed.");
  return data;
}
const bytes=(value:string)=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const formatBytes=(value:number)=>value<1024?value+" B":value<1024*1024?(value/1024).toFixed(1)+" KB":(value/1024/1024).toFixed(1)+" MB";
const formatRate=(value:number)=>formatBytes(value)+"/s";
const formatDuration=(seconds:number)=>{if(!Number.isFinite(seconds)||seconds<=0)return "—";const whole=Math.ceil(seconds);return whole<60?whole+"s":whole<3600?Math.floor(whole/60)+"m "+whole%60+"s":Math.floor(whole/3600)+"h "+Math.floor((whole%3600)/60)+"m";};

export default function TransferDashboard({privateBundle,userId}:{privateBundle:PrivateBundle;userId:string}) {
  const [recipientMode,setRecipientMode]=useState<"registered"|"guest">(() => window.localStorage.getItem("raven-default-recipient") === "guest" ? "guest" : "registered");
  const [recipientName,setRecipientName]=useState("");
  const [guestLink,setGuestLink]=useState("");
  const [guestSecret,setGuestSecret]=useState("");
  const [recipient,setRecipient]=useState<UserKey|null>(null);
  const [file,setFile]=useState<File|null>(null);
  const [busy,setBusy]=useState(false);
  const [paused,setPaused]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [progress,setProgress]=useState(0);
  const [uploadStats,setUploadStats]=useState({uploaded:0,speed:0,eta:0});
  const [nextChunk,setNextChunk]=useState(0);
  const [transferId,setTransferId]=useState<string|null>(null);
  const [fileKey,setFileKey]=useState<Uint8Array|null>(null);
  const [inbox,setInbox]=useState<InboxItem[]>([]);
  const [sent,setSent]=useState<any[]>([]);
  const [notifications,setNotifications]=useState<NotificationItem[]>([]);
  const [transferFilter,setTransferFilter]=useState<"all"|"sending"|"received"|"available"|"failed"|"expired">("all");
  const [transferSearch,setTransferSearch]=useState("");
  const [usage,setUsage]=useState<{committedBytes:number;reservedBytes:number}>({committedBytes:0,reservedBytes:0});
  const [checkpoints,setCheckpoints]=useState<TransferCheckpoint[]>([]);
  const [activeCheckpoint,setActiveCheckpoint]=useState<TransferCheckpoint|null>(null);
  const pauseRef=useRef(false);

  const refresh=useCallback(async()=>{
    const [incoming,outgoing,used,alerts]=await Promise.all([
      api("/api/v1/inbox"),api("/api/v1/transfers"),api("/api/v1/storage/usage"),api("/api/v1/notifications")
    ]);
    setInbox(incoming.transfers||[]);
    setSent(outgoing.transfers||[]);
    setUsage(used);
    setNotifications(alerts.notifications||[]);
  },[]);

  useEffect(()=>{refresh().catch(e=>setError(e.message));listCheckpoints(userId).then(setCheckpoints).catch(e=>setError("Local resume storage is unavailable: "+e.message));},[refresh,userId]);

  async function ensureTrustedKey(key:{userId:string;keyVersion:number;fingerprint:string;username?:string}){
    const details={userId:key.userId,keyVersion:key.keyVersion,fingerprint:key.fingerprint};
    try{
      await api("/api/v1/trusted-keys",details);
    }catch(error){
      const message=(error as Error).message;
      if(message!=="This person's encryption key has changed. Raven stopped the transfer to protect your files.")throw error;
      const shortFingerprint=key.fingerprint.match(/.{1,4}/g)?.join(" ")||key.fingerprint;
      const approved=window.confirm("The encryption key for "+(key.username?"@"+key.username:"this person")+" has changed.\n\nNew fingerprint:\n"+shortFingerprint+"\n\nOnly continue if you independently checked this fingerprint with the person using a trusted channel. Trust this new key?");
      if(!approved)throw new Error("Transfer stopped. The changed encryption key was not approved.");
      await api("/api/v1/trusted-keys",{...details,replace:true});
    }
  }

  async function lookupRecipient(){
    setError("");setRecipient(null);
    try{
      const data=await api("/api/v1/users/lookup?username="+encodeURIComponent(recipientName.trim()));
      setRecipient(data);
    }catch(e){setError((e as Error).message);}
  }

  async function startTransfer(resume=false){
    if(!file)return;
    if(recipientMode==="registered"&&!recipient&&!resume)return setError("Look up a Raven recipient first.");
    if(!resume&&(file.size<=0||file.size>MAX_FILE))return setError("V1 supports files up to 500 MB.");
    if(!resume){
      setError("");setNotice("");setGuestLink("");setGuestSecret("");setBusy(true);setPaused(false);pauseRef.current=false;
      try{
        let guestKeys:{privateKey:string;publicKey:string}|null=null;
        let guestToken="";
        if(recipientMode==="registered"){
          await ensureTrustedKey({userId:recipient!.userId,keyVersion:recipient!.keyVersion,fingerprint:recipient!.fingerprint,username:recipient!.username});
        }else{
          guestKeys=createGuestRecipientKeys();
          guestToken=createGuestAccessToken();
        }
        const created=await api("/api/v1/transfers",{fileName:file.name,sizeBytes:file.size,contentType:file.type||"application/octet-stream"},{"Idempotency-Key":crypto.randomUUID()});
        const id=created.transferId as string;
        const key=createTransferFileKey();
        const identity=await api("/api/v1/keys/me");
        if(!identity.key)throw new Error("Your encryption identity is not ready.");
        const envelope=await createRecipientEnvelope({
          fileKey:key,transferId:id,recipientKeyVersion:recipientMode==="registered"?recipient!.keyVersion:1,
          recipientX25519PublicKey:recipientMode==="registered"?recipient!.keyAgreementPublicKey:guestKeys!.publicKey,
          senderEd25519PrivateKey:privateBundle.ed25519PrivateKey,
          senderEd25519PublicKey:identity.key.signingPublicKey
        });
        if(recipientMode==="registered"){
          await api("/api/v1/transfers/"+id+"/recipient",{username:recipient!.username,envelope});
        }else{
          await api("/api/v1/transfers/"+id+"/guest",{accessToken:guestToken,envelope});
          setGuestLink(location.origin+"/guest#"+encodeURIComponent(guestToken));
          setGuestSecret(guestKeys!.privateKey);
          setNotice("Guest access created. Share the link and decryption secret separately; the secret is not stored by Raven.");
        }
        const wrappedFileKey=await wrapTransferFileKey(key,privateBundle.x25519PrivateKey,id);
        const checkpoint:TransferCheckpoint={transferId:id,ownerUserId:userId,fileName:file.name,fileSize:file.size,lastModified:file.lastModified,contentType:file.type||"application/octet-stream",recipientUsername:recipientMode==="registered"?recipient!.username:"guest",wrappedFileKey,createdAt:Date.now()};
        await saveCheckpoint(checkpoint);
        setCheckpoints(v=>[...v.filter(x=>x.transferId!==id),checkpoint]);
        setActiveCheckpoint(checkpoint);
        setTransferId(id);setFileKey(key);setNextChunk(0);setProgress(0);
        await uploadChunks(id,key,file,0,checkpoint);
      }catch(e){setError((e as Error).message);setBusy(false);}
    }else if(transferId&&fileKey){
      setError("");setBusy(true);setPaused(false);pauseRef.current=false;
      if(!activeCheckpoint){setBusy(false);setError("The local resume checkpoint is missing. Start a new transfer.");return;}
      await uploadChunks(transferId,fileKey,file,nextChunk,activeCheckpoint);
    }
  }

  async function resumeSavedCheckpoint(checkpoint:TransferCheckpoint){
    if(!file)return setError("Select the original file first.");
    if(file.name!==checkpoint.fileName||file.size!==checkpoint.fileSize||file.lastModified!==checkpoint.lastModified)return setError("Select the exact original file to resume this transfer.");
    setError("");setNotice("");setBusy(true);setPaused(false);pauseRef.current=false;
    try{
      const key=await unwrapTransferFileKey(checkpoint.wrappedFileKey,privateBundle.x25519PrivateKey,checkpoint.transferId);
      setTransferId(checkpoint.transferId);setFileKey(key);setActiveCheckpoint(checkpoint);setNextChunk(0);setProgress(0);
      await uploadChunks(checkpoint.transferId,key,file,0,checkpoint);
    }catch(e){setBusy(false);setError("Could not restore this transfer checkpoint: "+(e as Error).message);}
  }

  async function uploadChunks(id:string,key:Uint8Array,source:File,start:number,checkpoint:TransferCheckpoint){
    const attemptStartedAt=Date.now();
    const startingBytes=Math.min(source.size,start*CHUNK_SIZE);
    setUploadStats({uploaded:startingBytes,speed:0,eta:0});
    let stage = "checking the transfer";
    let activeChunk = start + 1;
    try{
      const count=Math.ceil(source.size/CHUNK_SIZE);
      const manifest=await api("/api/v1/transfers/"+id+"/chunks");
      for(let index=start;index<count;index++){
        activeChunk = index + 1;
        if(pauseRef.current){setNextChunk(index);setPaused(true);setBusy(false);return;}
        stage = "reading file chunk " + activeChunk;
        const plain=new Uint8Array(await source.slice(index*CHUNK_SIZE,Math.min(source.size,(index+1)*CHUNK_SIZE)).arrayBuffer());
        const existing=manifest.chunks?.find((x:any)=>Number(x.chunk_index)===index);
        if(existing?.state==="verified"){
          stage = "verifying previously uploaded chunk " + activeChunk;
          const auth=await api("/api/v1/transfers/"+id+"/chunks/"+index+"/download",{});
          const response=auth.downloadPath?await fetch(API+auth.downloadPath,{credentials:"include"}):await fetch(auth.downloadUrl);
          if(!response.ok)throw new Error("Could not verify an already-uploaded chunk while resuming.");
          const ciphertext=new Uint8Array(await response.arrayBuffer());
          const recovered=await decryptTransferChunk(key,{protocolVersion:1,transferId:id,chunkIndex:index,plaintextSize:Number(existing.plaintext_size_bytes),nonce:existing.nonce,ciphertext,sha256:String(existing.ciphertext_sha256).trim()});
          if(recovered.length!==plain.length||recovered.some((value,i)=>value!==plain[i]))throw new Error("The selected file does not match the previously uploaded file. Resume was stopped.");
          setNextChunk(index+1);setProgress(Math.round((Math.min(source.size,(index+1)*CHUNK_SIZE)/source.size)*100));
          setUploadStats({uploaded:Math.min(source.size,(index+1)*CHUNK_SIZE),speed:0,eta:0});
          continue;
        }
        stage = "encrypting chunk " + activeChunk;
        const encrypted=await encryptTransferChunk(key,id,index,plain);
        const uploadBytes=new Uint8Array(encrypted.ciphertext.length);uploadBytes.set(encrypted.ciphertext);
        stage = "requesting upload authorization for chunk " + activeChunk;
        const attempt=await api("/api/v1/transfers/"+id+"/chunks/"+index+"/attempts",{},{"Idempotency-Key":crypto.randomUUID()});
        stage = "uploading chunk " + activeChunk;
        const uploaded=await fetch(API+attempt.uploadUrl,{method:"PUT",credentials:"include",headers:{"Content-Type":"application/octet-stream"},body:uploadBytes.buffer});
        if(!uploaded.ok){const d=await uploaded.json().catch(()=>({}));throw new Error(d.message||"Chunk upload failed.");}
        stage = "verifying uploaded chunk " + activeChunk;
        await api("/api/v1/transfers/"+id+"/chunks/"+index+"/complete",{attemptId:attempt.attemptId,sha256:encrypted.sha256,nonce:encrypted.nonce});
        const completedBytes=Math.min(source.size,(index+1)*CHUNK_SIZE);
        const elapsed=Math.max((Date.now()-attemptStartedAt)/1000,0.001);
        const speed=(completedBytes-startingBytes)/elapsed;
        setNextChunk(index+1);setProgress(Math.round((completedBytes/source.size)*100));
        setUploadStats({uploaded:completedBytes,speed,eta:speed>0?(source.size-completedBytes)/speed:0});
      }
      stage = "finishing the transfer";
      await deleteCheckpoint(id);
      setCheckpoints(v=>v.filter(x=>x.transferId!==id));
      setActiveCheckpoint(null);
      setNotice("Transfer uploaded and verified. It is now available in the recipient inbox.");
      setBusy(false);setPaused(false);setFile(null);setFileKey(null);setTransferId(null);setNextChunk(0);
      await refresh();
    }catch(e){
      const reason = e instanceof Error ? e.message : "Unknown browser or network error.";
      setError("Raven stopped while " + stage + " (chunk " + activeChunk + " of " + Math.ceil(source.size/CHUNK_SIZE) + "): " + reason + " Your encrypted resume checkpoint is saved in this browser. Select the same file to continue.");
      setBusy(false);setPaused(true);
    }
  }

  async function revokeGuest(id:string){
    if(!window.confirm("Revoke this guest link now? The guest will no longer be able to start new downloads."))return;
    try{await api("/api/v1/transfers/"+id+"/guest/revoke",{});setNotice("Guest access revoked.");await refresh();}
    catch(e){setError((e as Error).message);}
  }

  async function cancelTransfer(id:string){
    if(!window.confirm("Cancel this transfer? Raven will revoke new downloads and queue encrypted object deletion."))return;
    try{await api("/api/v1/transfers/"+id+"/cancel",{});setNotice("Transfer cancelled. Its stored ciphertext is queued for deletion.");await refresh();}
    catch(e){setError((e as Error).message);}
  }

  function pauseUpload(){pauseRef.current=true;setPaused(true);}

  function matchesTransfer(item:any,direction:"sent"|"received"){
    const query=transferSearch.trim().toLowerCase();
    const searchable=String(item.file_name||"").toLowerCase()+" "+String(item.sender_username||"").toLowerCase()+" "+String(item.state||"").toLowerCase();
    if(query&&!searchable.includes(query))return false;
    if(transferFilter==="sending")return direction==="sent"&&item.state==="uploading";
    if(transferFilter==="received")return direction==="received";
    if(transferFilter==="available")return item.state==="ready";
    if(transferFilter==="failed")return item.state==="failed";
    if(transferFilter==="expired")return ["expired","cancelled"].includes(item.state);
    return true;
  }

  async function receive(item:InboxItem){
    setError("");setNotice("Connecting to the sender…");
    try{
      let manifest:Manifest=await api("/api/v1/inbox/"+item.id);
      if(!manifest.trusted){
        await ensureTrustedKey({userId:manifest.sender.userId,keyVersion:manifest.sender.keyVersion,fingerprint:manifest.sender.fingerprint,username:manifest.sender.username});
      }
      const key=await openRecipientEnvelope({
        envelope:manifest.envelope,recipientX25519PrivateKey:privateBundle.x25519PrivateKey,
        expectedSenderEd25519PublicKey:manifest.sender.signingPublicKey
      });
      const received=new Map<number,ArrayBuffer>();
      while(true){
        for(const chunk of manifest.chunks){
          if(chunk.state!=="verified"||received.has(chunk.chunk_index))continue;
          const authorization=await api("/api/v1/transfers/"+item.id+"/chunks/"+chunk.chunk_index+"/download",{});
          const response=authorization.downloadPath
            ? await fetch(API+authorization.downloadPath,{credentials:"include"})
            : await fetch(authorization.downloadUrl);
          if(!response.ok)throw new Error("Could not download chunk "+(chunk.chunk_index+1)+".");
          const ciphertext=new Uint8Array(await response.arrayBuffer());
          const plain=await decryptTransferChunk(key,{
            protocolVersion:1,transferId:item.id,chunkIndex:chunk.chunk_index,
            plaintextSize:chunk.plaintext_size_bytes,nonce:chunk.nonce!,
            ciphertext,sha256:chunk.ciphertext_sha256!
          });
          received.set(chunk.chunk_index,plain.buffer as ArrayBuffer);
          setNotice("Receiving "+manifest.transfer.fileName+" · "+received.size+" of "+manifest.transfer.chunkCount+" verified chunks");
        }
        if(manifest.transfer.state==="ready"&&received.size===manifest.transfer.chunkCount)break;
        if(["expired","cancelled","failed"].includes(manifest.transfer.state)){
          throw new Error("This transfer was closed before the download finished.");
        }
        await new Promise(resolve=>setTimeout(resolve,2000));
        manifest=await api("/api/v1/inbox/"+item.id);
      }
      const parts=Array.from({length:manifest.transfer.chunkCount},(_,index)=>received.get(index)!);
      const blob=new Blob(parts,{type:"application/octet-stream"});
      const url=URL.createObjectURL(blob);
      const anchor=document.createElement("a");anchor.href=url;anchor.download=manifest.transfer.fileName;anchor.click();
      URL.revokeObjectURL(url);
      setNotice("Downloaded and decrypted "+manifest.transfer.fileName+".");
    }catch(e){setError((e as Error).message);setNotice("");}
  }

  return <section className="transfer-workspace">
    <div className="workspace-heading"><div><p className="eyebrow">RAVEN TRANSFERS</p><h2>Send a file</h2></div><span className="storage-pill">{formatBytes(usage.committedBytes)} stored</span></div>
    <p className="muted">Files are encrypted in this browser before upload. Raven stores encrypted chunks only.</p>
    <div className="transfer-form">
      <div className="inline-field"><button type="button" className={recipientMode==="registered"?"":"secondary"} onClick={()=>{setRecipientMode("registered");setGuestLink("");setGuestSecret("");}} disabled={busy}>Raven recipient</button><button type="button" className={recipientMode==="guest"?"":"secondary"} onClick={()=>{setRecipientMode("guest");setRecipient(null);setGuestLink("");setGuestSecret("");}} disabled={busy}>Guest link</button></div>
      {recipientMode==="registered"?<>
        <label>Recipient's Raven username
          <div className="inline-field"><input value={recipientName} onChange={e=>{setRecipientName(e.target.value);setRecipient(null);}} placeholder="e.g. alex_raven"/><button type="button" className="secondary compact" onClick={lookupRecipient} disabled={!recipientName.trim()||busy}>Find</button></div>
        </label>
        {recipient&&<div className="recipient-preview"><b>@{recipient.username}</b><span>Raven recipient · ready to receive</span><small>Fingerprint: {recipient.fingerprint.match(/.{1,4}/g)?.join(" ")}</small></div>}
      </>:<p className="hint">Create a one-time guest link. The access link and decryption secret are separate; share the secret through a different trusted channel.</p>}
      <label className="file-dropzone" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(!busy&&e.dataTransfer.files?.[0])setFile(e.dataTransfer.files[0]);}}> <span className="file-drop-icon">↥</span><b>{file ? "Choose a different file" : "Choose a file or drop it here"}</b><small>{file ? file.name+" · "+formatBytes(file.size) : "Single file · up to 500 MB"}</small><input type="file" onChange={e=>setFile(e.target.files?.[0]||null)} disabled={busy}/></label>
      {file&&<p className="hint">{file.name} · {formatBytes(file.size)}</p>}
      {file&&checkpoints.filter(cp=>cp.ownerUserId===userId&&cp.fileName===file.name&&cp.fileSize===file.size&&cp.lastModified===file.lastModified).map(cp=><button key={cp.transferId} type="button" className="secondary" disabled={busy} onClick={()=>resumeSavedCheckpoint(cp)}>Resume saved transfer to @{cp.recipientUsername}</button>)}
      {guestLink&&<div className="recipient-preview"><b>Guest access link</b><code>{guestLink}</code><button type="button" className="secondary compact" onClick={()=>navigator.clipboard.writeText(guestLink)}>Copy link</button><b>Separate decryption secret</b><code>{guestSecret}</code><button type="button" className="secondary compact" onClick={()=>navigator.clipboard.writeText(guestSecret)}>Copy secret</button><small>Do not send the secret in the same message as the link. Raven stores only a hash of the access token, never this decryption secret.</small></div>}
      {busy&&<div className="progress-area raven-progress-area"><div className="raven-flight-track" role="progressbar" aria-label="File upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><div className="raven-flight-trail" style={{width:progress+"%"}}/><span className="raven-flight-bird" style={{left:`${Math.min(96,Math.max(2,progress))}%`}} aria-hidden="true">🐦‍⬛</span><span className="raven-flight-spark raven-spark-one" aria-hidden="true">✦</span><span className="raven-flight-spark raven-spark-two" aria-hidden="true">✦</span></div><div className="progress-label"><span>{progress}% uploaded</span><span>{formatBytes(uploadStats.uploaded)} / {file?formatBytes(file.size):"—"}</span></div><div className="progress-label"><span>{uploadStats.speed>0?formatRate(uploadStats.speed):"Calculating speed…"}</span><span>About {formatDuration(uploadStats.eta)} remaining</span></div></div>}
      {paused&&file&&transferId&&fileKey
        ? <button type="button" onClick={()=>startTransfer(true)}>Resume upload</button>
        : <button type="button" disabled={!file||(recipientMode==="registered"&&!recipient)||busy} onClick={()=>startTransfer(false)}>Encrypt and send</button>}
      {busy&&<button type="button" className="secondary" onClick={pauseUpload}>Pause after current chunk</button>}
    </div>
    <div className="workspace-section"><div className="section-title"><h3>Notifications</h3><button className="link" onClick={()=>refresh().catch(e=>setError(e.message))}>Refresh</button></div>
      {notifications.length===0?<p className="hint">You are all caught up.</p>:notifications.map(note=><div className="transfer-row" key={note.id}><div><b>{note.notification_type==="transfer_received"?"A file was sent to you":note.notification_type==="transfer_expiring_12h"?"A transfer expires within 12 hours":note.notification_type==="transfer_expiring_1h"?"A transfer expires within 1 hour":"Raven update"}</b><span>{new Date(note.created_at).toLocaleString()}</span><small>{note.read_at?"Read":"New"}</small></div>{!note.read_at&&<button className="secondary compact" onClick={()=>api("/api/v1/notifications/"+note.id+"/read",{}).then(refresh).catch(e=>setError(e.message))}>Mark read</button>}</div>)}
    </div>
    <div className="workspace-section transfer-manager-toolbar"><div className="section-title"><div><p className="eyebrow">TRANSFER MANAGER</p><h3>Find a transfer</h3></div><span className="state-label">{inbox.length+sent.length} total</span></div><input className="transfer-search" value={transferSearch} onChange={e=>setTransferSearch(e.target.value)} placeholder="Search files, people or status…"/><div className="transfer-filter-list">{([{id:"all",label:"All"},{id:"sending",label:"Sending"},{id:"received",label:"Received"},{id:"available",label:"Available"},{id:"failed",label:"Failed"},{id:"expired",label:"Expired"}] as const).map(option=><button key={option.id} className={transferFilter===option.id?"transfer-filter active":"transfer-filter"} onClick={()=>setTransferFilter(option.id)}>{option.label}</button>)}</div></div>
    <div className="workspace-section"><div className="section-title"><h3>Received files</h3><button className="link" onClick={()=>refresh().catch(e=>setError(e.message))}>Refresh</button></div>
      {inbox.filter(item=>matchesTransfer(item,"received")).length===0?<p className="hint">{inbox.length===0?"Files sent to your Raven username will appear here.":"No received files match this filter."}</p>:inbox.filter(item=>matchesTransfer(item,"received")).map(item=><div className="transfer-row" key={item.id}><div><b>{item.file_name}</b><span>From @{item.sender_username} · {formatBytes(Number(item.declared_size_bytes))} · {item.state}</span><small>Key fingerprint: {item.sender_fingerprint?.slice(0,16)}…</small></div><button className="secondary compact" onClick={()=>receive(item)} disabled={!["ready","uploading"].includes(item.state)}>{item.state==="uploading"?"Receive live":"Download"}</button></div>)}
    </div>
    <div className="workspace-section"><div className="section-title"><h3>Sent files</h3><button className="link" onClick={()=>refresh().catch(e=>setError(e.message))}>Refresh</button></div>
      {sent.filter((item:any)=>matchesTransfer(item,"sent")).length===0?<p className="hint">{sent.length===0?"Your sent transfers will appear here.":"No sent files match this filter."}</p>:sent.filter((item:any)=>matchesTransfer(item,"sent")).map((item:any)=><div className="transfer-row" key={item.id}><div><b>{item.file_name}</b><span>{formatBytes(Number(item.declared_size_bytes))} · {item.state}</span></div>{["uploading","ready"].includes(item.state)?<><button className="secondary compact" onClick={()=>cancelTransfer(item.id)}>Cancel</button>{item.recipient_type==="guest"&&<button className="secondary compact" onClick={()=>revokeGuest(item.id)}>Revoke guest</button>}</>:<span className="state-label">{item.state}</span>}</div>)}
    </div>
    {notice&&<p className="notice">{notice}</p>}
    {error&&<p className="error">{error}</p>}
    <p className="hint">This deployment uses the configured object-storage provider. Files are encrypted in your browser before Raven sends them to storage.</p>
  </section>;
}
