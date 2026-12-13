import { createHash } from "node:crypto";
import {
  S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, CopyObjectCommand,
  DeleteObjectCommand, ListObjectsV2Command
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "./config.js";

const configured = !!(config.R2_ACCOUNT_ID && config.R2_ACCESS_KEY_ID && config.R2_SECRET_ACCESS_KEY && config.R2_BUCKET);
const client = configured ? new S3Client({
  region: "auto",
  endpoint: `https://${config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: config.R2_ACCESS_KEY_ID, secretAccessKey: config.R2_SECRET_ACCESS_KEY },
  forcePathStyle: true
}) : null;

export function assertStorageConfigured(): S3Client {
  if (!client || !config.R2_BUCKET) throw new Error("R2_NOT_CONFIGURED");
  return client;
}
export async function createUploadUrl(key:string,contentType:string,contentLength:number,expiresIn=300) {
  assertStorageConfigured();
  const command=new PutObjectCommand({Bucket:config.R2_BUCKET,Key:key,ContentType:contentType,ContentLength:contentLength});
  return getSignedUrl(client!,command,{expiresIn});
}
export async function verifyAndPromote(tempKey:string,acceptedKey:string,expectedSize:number,expectedSha256:string) {
  assertStorageConfigured();
  const head=await client!.send(new HeadObjectCommand({Bucket:config.R2_BUCKET,Key:tempKey}));
  if(Number(head.ContentLength)!==expectedSize) throw new Error("OBJECT_SIZE_MISMATCH");
  const object=await client!.send(new GetObjectCommand({Bucket:config.R2_BUCKET,Key:tempKey}));
  if(!object.Body) throw new Error("OBJECT_BODY_MISSING");
  const bytes=await object.Body.transformToByteArray();
  if(bytes.byteLength!==expectedSize) throw new Error("OBJECT_SIZE_MISMATCH");
  const digest=createHash("sha256").update(bytes).digest("hex");
  if(digest!==expectedSha256.toLowerCase()) throw new Error("OBJECT_HASH_MISMATCH");
  await client!.send(new CopyObjectCommand({
    Bucket:config.R2_BUCKET,Key:acceptedKey,
    CopySource:`${config.R2_BUCKET}/${tempKey.split("/").map(encodeURIComponent).join("/")}`,
    MetadataDirective:"REPLACE",ContentType:head.ContentType || "application/octet-stream"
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
  assertStorageConfigured();
  return getSignedUrl(client!,new GetObjectCommand({Bucket:config.R2_BUCKET,Key:key}),{expiresIn});
}
export async function deleteObject(key:string) {
  assertStorageConfigured();
  await client!.send(new DeleteObjectCommand({Bucket:config.R2_BUCKET,Key:key}));
}
export async function listStoredObjects(prefix:string,continuationToken?:string) {
  assertStorageConfigured();
  return client!.send(new ListObjectsV2Command({Bucket:config.R2_BUCKET,Prefix:prefix,ContinuationToken:continuationToken}));
}
