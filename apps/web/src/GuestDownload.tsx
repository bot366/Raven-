import { useEffect, useState } from "react";
import { decryptTransferChunk, openRecipientEnvelope, type KeyEnvelope } from "./transfer-crypto";

const API=(import.meta as any).env.VITE_API_BASE_URL ?? ((import.meta as any).env.DEV ? "http://localhost:4000" : "");
type GuestManifest={
  transfer:{id:string;fileName:string;declaredSizeBytes:number;chunkCount:number;state:string;expiresAt:string|null};
  sender:{username:string;signingPublicKey:string;fingerprint:string};
  envelope:KeyEnvelope;
  chunks:{chunk_index:number;plaintext_size_bytes:number;ciphertext_sha256:string|null;nonce:string|null;state:string}[];
};

async function request(path:string,body:unknown){
  const response=await fetch(API+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json().catch(()=>({message:"Unexpected server response."}));
  if(!response.ok)throw new Error(data.message||"Guest transfer request failed.");
  return data;
}

export default function GuestDownload(){
  const [token]=useState(()=>{const value=decodeURIComponent(window.location.hash.slice(1));window.history.replaceState(null,"",window.location.pathname+window.location.search);return value;});
  const [secret,setSecret]=useState("");
  const [manifest,setManifest]=useState<GuestManifest|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");

  useEffect(()=>{
    if(!token){setError("This guest link is missing its access token.");return;}
    request("/api/v1/guest/open",{accessToken:token}).then(setManifest).catch(e=>setError(e.message));
  },[token]);

  async function download(){
    if(!token)return setError("The guest link is invalid.");
    if(!secret.trim())return setError("Enter the separate decryption secret from the sender.");
    setBusy(true);setError("");setNotice("Verifying sender identity…");
    try{
      let current:GuestManifest=await request("/api/v1/guest/open",{accessToken:token});
      const accepted=window.confirm("Sender identity check\n\nSender: @"+current.sender.username+"\nFingerprint:\n"+current.sender.fingerprint.match(/.{1,4}/g)?.join(" ")+"\n\nOnly continue if you have verified this fingerprint with the sender through a trusted channel.");
      if(!accepted){setBusy(false);setNotice("");return;}
      const key=await openRecipientEnvelope({envelope:current.envelope,recipientX25519PrivateKey:secret.trim(),expectedSenderEd25519PublicKey:current.sender.signingPublicKey});
      const received=new Map<number,ArrayBuffer>();
      while(true){
        for(const chunk of current.chunks){
          if(chunk.state!=="verified"||received.has(chunk.chunk_index))continue;
          const auth=await request("/api/v1/guest/chunks/"+chunk.chunk_index+"/download",{accessToken:token});
          const response=await fetch(auth.downloadUrl);
          if(!response.ok)throw new Error("Could not download chunk "+(chunk.chunk_index+1)+".");
          const ciphertext=new Uint8Array(await response.arrayBuffer());
          const plain=await decryptTransferChunk(key,{protocolVersion:1,transferId:current.transfer.id,chunkIndex:chunk.chunk_index,plaintextSize:chunk.plaintext_size_bytes,nonce:chunk.nonce!,ciphertext,sha256:chunk.ciphertext_sha256!});
          received.set(chunk.chunk_index,plain.buffer as ArrayBuffer);
          setNotice("Receiving "+current.transfer.fileName+" · "+received.size+" of "+current.transfer.chunkCount+" verified chunks");
        }
        if(current.transfer.state==="ready"&&received.size===current.transfer.chunkCount)break;
        if(["expired","cancelled","failed"].includes(current.transfer.state))throw new Error("This guest transfer has expired or been revoked.");
        await new Promise(resolve=>setTimeout(resolve,2000));
        current=await request("/api/v1/guest/open",{accessToken:token});
      }
      const parts=Array.from({length:current.transfer.chunkCount},(_,index)=>received.get(index)!);
      const blob=new Blob(parts,{type:"application/octet-stream"});
      const url=URL.createObjectURL(blob);
      const anchor=document.createElement("a");anchor.href=url;anchor.download=current.transfer.fileName;anchor.click();
      URL.revokeObjectURL(url);
      setNotice("Downloaded and decrypted "+current.transfer.fileName+".");
    }catch(e){setError((e as Error).message);setNotice("");}
    finally{setBusy(false);}
  }

  return <main className="shell">
    <header><div className="mark">R</div><div><strong>RAVEN WORKS</strong><span>Secure guest transfer</span></div></header>
    <section className="panel">
      <p className="eyebrow">GUEST DOWNLOAD</p>
      <h1>Your file is waiting.</h1>
      {manifest?<><p className="muted">From @{manifest.sender.username} · {manifest.transfer.fileName}</p><div className="recipient-preview"><b>Sender fingerprint</b><code>{manifest.sender.fingerprint.match(/.{1,4}/g)?.join(" ")}</code><small>Verify this fingerprint with the sender before continuing. The transfer is available for a limited time after upload completes.</small></div></>:<p className="muted">Checking your guest access link…</p>}
      <label>Separate decryption secret<input value={secret} onChange={e=>setSecret(e.target.value)} placeholder="Paste the secret shared separately" autoComplete="off"/></label>
      <button onClick={download} disabled={!manifest||busy}>{busy?"Receiving…":"Verify and download"}</button>
      {notice&&<p className="notice">{notice}</p>}
      {error&&<p className="error">{error}</p>}
      <p className="hint">The access token and decryption secret are different. Raven receives the access token to authorize the download, but the decryption secret stays in this browser.</p>
    </section>
  </main>;
}
