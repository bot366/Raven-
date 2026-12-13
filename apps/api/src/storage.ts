import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rm, readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, CopyObjectCommand,
  DeleteObjectCommand, ListObjectsV2Command
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "./config.js";

const configured = !!(config.R2_ACCOUNT_ID && config.R2_ACCESS_KEY_ID && config.R2_SECRET_ACCESS_KEY && config.R2_BUCKET);
const client = configured ? new S3Client({
  region: "auto",
  endpoint: \`https://\${config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com\`,
  credentials: { accessKeyId: config.R2_ACCESS_KEY_ID, secretAccessKey: config.R2_SECRET_ACCESS_KEY },
  forcePathStyle: true
}) : null;

export function storageDriver() { return config.STORAGE_DRIVER; }
export function assertStorageConfigured(): S3Client | null {
  if (config.STORAGE_DRIVER === "r2") {
    if (!client || !config.R2_BUCKET) throw new Error("R2_NOT_CONFIGURED");
    return client;
  }
  if (!config.LOCAL_STORAGE_DIR) throw new Error("LOCAL_STORAGE_NOT_CONFIGURED");
  return null;
}
function localPath(key: string) {
  if (!key || key.startsWith("/") || key.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("INVALID_OBJECT_KEY");
  }
  const root = path.resolve(config.LOCAL_STORAGE_DIR);
  const target = path.resolve(root, key);
  if (!target.startsWith(root + path.sep)) throw new Error("INVALID_OBJECT_KEY");
  return target;
}
export async function storeLocalAttempt(key: string, bytes: Buffer) {
  if (config.STORAGE_DRIVER !== "local") throw new Error("LOCAL_STORAGE_DISABLED");
  assertStorageConfigured();
  const target = localPath(key);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: "wx" });
}
export async function readLocalObject(key: string): Promise<Buffer> {
  if (config.STORAGE_DRIVER !== "local") throw new Error("LOCAL_STORAGE_DISABLED");
  assertStorageConfigured();
  return readFile(localPath(key));
}
export async function createUploadUrl(key:string,contentType:string,contentLength:number,expiresIn=300) {
  if (config.STORAGE_DRIVER !== "r2") throw new Error("LOCAL_UPLOAD_USES_API_ENDPOINT");
  assertStorageConfigured();
  const command=new PutObjectCommand({Bucket:config.R2_BUCKET,Key:key,ContentType:contentType,ContentLength:contentLength});
  return getSignedUrl(client!,command,{expiresIn});
}
export async function verifyAndPromote(tempKey:string,acceptedKey:string,expectedSize:number,expectedSha256:string) {
  assertStorageConfigured();
  let bytes: Buffer;
  if (config.STORAGE_DRIVER === "local") {
    bytes = await readLocalObject(tempKey);
  } else {
    const head=await client!.send(new HeadObjectCommand({Bucket:config.R2_BUCKET,Key:tempKey}));
    if(Number(head.ContentLength)!==expectedSize) throw new Error("OBJECT_SIZE_MISMATCH");
    const object=await client!.send(new GetObjectCommand({Bucket:config.R2_BUCKET,Key:tempKey}));
    if(!object.Body) throw new Error("OBJECT_BODY_MISSING");
    bytes=Buffer.from(await object.Body.transformToByteArray());
  }
  if(bytes.byteLength!==expectedSize) throw new Error("OBJECT_SIZE_MISMATCH");
  const digest=createHash("sha256").update(bytes).digest("hex");
  if(digest!==expectedSha256.toLowerCase()) throw new Error("OBJECT_HASH_MISMATCH");
  if (config.STORAGE_DRIVER === "local") {
    const target=localPath(acceptedKey);
    await mkdir(path.dirname(target),{recursive:true});
    await writeFile(target,bytes,{flag:"wx"}).catch(async error=>{
      if((error as NodeJS.ErrnoException).code!=="EEXIST") throw error;
      const existing=await readFile(target);
      if(existing.byteLength!==expectedSize || createHash("sha256").update(existing).digest("hex")!==expectedSha256.toLowerCase()) throw new Error("PROMOTED_OBJECT_VERIFICATION_FAILED");
    });
    const accepted=await readFile(target);
    const promotedHash=createHash("sha256").update(accepted).digest("hex");
    if(accepted.byteLength!==expectedSize || promotedHash!==expectedSha256.toLowerCase()) throw new Error("PROMOTED_OBJECT_VERIFICATION_FAILED");
    await rm(localPath(tempKey),{force:true});
    return {size:accepted.byteLength,sha256:promotedHash};
  }
  await client!.send(new CopyObjectCommand({
    Bucket:config.R2_BUCKET,Key:acceptedKey,
    CopySource:\`\${config.R2_BUCKET}/\${tempKey.split("/").map(encodeURIComponent).join("/")}\`,
    MetadataDirective:"REPLACE",ContentType:"application/octet-stream"
  }));
  const accepted=await client!.send(new GetObjectCommand({Bucket:config.R2_BUCKET,Key:acceptedKey}));
  if(!accepted.Body) throw new Error("PROMOTED_OBJECT_MISSING");
  const promotedBytes=await accepted.Body.transformToByteArray();
  const promotedHash=createHash("sha256").update(promotedBytes).digest("hex");
  if(promotedBytes.byteLength!==expectedSize || promotedHash!==expectedSha256.toLowerCase()) {
    throw new Error("PROMOTED_OBJECT_VERIFICATION_FAILED");
  }
  await client!.send(new DeleteObjectCommand({Bucket:config.R2_BUCKET,Key:tempKey}));
  return {size:promotedBytes.byteLength,sha256:promotedHash};
}
export async function createDownloadUrl(key:string,expiresIn=300) {
  if (config.STORAGE_DRIVER !== "r2") throw new Error("LOCAL_DOWNLOAD_USES_API_ENDPOINT");
  assertStorageConfigured();
  return getSignedUrl(client!,new GetObjectCommand({Bucket:config.R2_BUCKET,Key:key}),{expiresIn});
}
export async function deleteObject(key:string) {
  assertStorageConfigured();
  if (config.STORAGE_DRIVER === "local") return rm(localPath(key),{force:true});
  await client!.send(new DeleteObjectCommand({Bucket:config.R2_BUCKET,Key:key}));
}
export async function listStoredObjects(prefix:string,continuationToken?:string) {
  assertStorageConfigured();
  if (config.STORAGE_DRIVER === "r2") return client!.send(new ListObjectsV2Command({Bucket:config.R2_BUCKET,Prefix:prefix,ContinuationToken:continuationToken}));
  const base=localPath(prefix);
  const entries=await readdir(base,{withFileTypes:true}).catch(()=>[]);
  const objects=[];
  for(const entry of entries) {
    const file=path.join(base,entry.name);
    if(entry.isDirectory()) continue;
    const info=await stat(file);
    objects.push({Key:path.relative(path.resolve(config.LOCAL_STORAGE_DIR),file).split(path.sep).join("/"),Size:info.size});
  }
  return {Contents:objects,IsTruncated:false};
}
