import type { LocalCheckpointKey } from "./transfer-crypto";

export type TransferCheckpoint = {
  transferId:string;
  ownerUserId:string;
  fileName:string;
  fileSize:number;
  lastModified:number;
  contentType:string;
  recipientUsername:string;
  wrappedFileKey:LocalCheckpointKey;
  createdAt:number;
};

const DB_NAME="raven-transfer-checkpoints";
const STORE="checkpoints";

function openDb():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB_NAME,1);
    request.onupgradeneeded=()=>request.result.createObjectStore(STORE,{keyPath:"transferId"});
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error||new Error("Could not open local transfer checkpoint storage."));
  });
}

export async function saveCheckpoint(value:TransferCheckpoint):Promise<void>{
  const db=await openDb();
  try{await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(STORE,"readwrite");
    tx.objectStore(STORE).put(value);
    tx.oncomplete=()=>resolve();
    tx.onerror=()=>reject(tx.error||new Error("Could not save transfer checkpoint."));
    tx.onabort=()=>reject(tx.error||new Error("Transfer checkpoint save was cancelled."));
  });}finally{db.close();}
}

export async function listCheckpoints(ownerUserId:string):Promise<TransferCheckpoint[]>{
  const db=await openDb();
  try{return await new Promise((resolve,reject)=>{
    const request=db.transaction(STORE,"readonly").objectStore(STORE).getAll();
    request.onsuccess=()=>resolve((request.result as TransferCheckpoint[]).filter(x=>x.ownerUserId===ownerUserId));
    request.onerror=()=>reject(request.error||new Error("Could not read transfer checkpoints."));
  });}finally{db.close();}
}

export async function deleteCheckpoint(transferId:string):Promise<void>{
  const db=await openDb();
  try{await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(STORE,"readwrite");
    tx.objectStore(STORE).delete(transferId);
    tx.oncomplete=()=>resolve();
    tx.onerror=()=>reject(tx.error||new Error("Could not remove transfer checkpoint."));
  });}finally{db.close();}
}
