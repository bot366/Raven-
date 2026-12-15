import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rm, readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, CopyObjectCommand,
  DeleteObjectCommand, ListObjectsV2Command, ListObjectVersionsCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "./config.js";

type ObjectClient = { client: S3Client; bucket: string };
function createObjectClient(): ObjectClient | null {
  if (config.STORAGE_DRIVER === "b2") {
    if (!config.B2_REGION || !config.B2_KEY_ID || !config.B2_APPLICATION_KEY || !config.B2_BUCKET) return null;
    const endpoint = config.B2_ENDPOINT || `https://s3.${config.B2_REGION}.backblazeb2.com`;
    return {
      bucket: config.B2_BUCKET,
      client: new S3Client({
        region: config.B2_REGION,
        endpoint,
        credentials: { accessKeyId: config.B2_KEY_ID, secretAccessKey: config.B2_APPLICATION_KEY },
        forcePathStyle: true
      })
    };
  }
  if (config.STORAGE_DRIVER === "r2") {
    if (!config.R2_ACCOUNT_ID || !config.R2_ACCESS_KEY_ID || !config.R2_SECRET_ACCESS_KEY || !config.R2_BUCKET) return null;
    return {
      bucket: config.R2_BUCKET,
      client: new S3Client({
        region: "auto",
        endpoint: `https://${config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId: config.R2_ACCESS_KEY_ID, secretAccessKey: config.R2_SECRET_ACCESS_KEY },
        forcePathStyle: true
      })
    };
  }
  return null;
}
const objectStore = createObjectClient();

export function storageDriver() { return config.STORAGE_DRIVER; }
export function assertStorageConfigured(): S3Client | null {
  if (config.STORAGE_DRIVER === "local") {
    if (!config.LOCAL_STORAGE_DIR) throw new Error("LOCAL_STORAGE_NOT_CONFIGURED");
    return null;
  }
  if (!objectStore) throw new Error(config.STORAGE_DRIVER.toUpperCase() + "_NOT_CONFIGURED");
  return objectStore.client;
}
function bucketName() {
  if (!objectStore) throw new Error("OBJECT_STORAGE_NOT_CONFIGURED");
  return objectStore.bucket;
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
export async function storeObjectAttempt(key: string, bytes: Buffer) {
  if (config.STORAGE_DRIVER === "local") throw new Error("OBJECT_STORAGE_REQUIRED");
  const client = assertStorageConfigured();
  await client!.send(new PutObjectCommand({
    Bucket: bucketName(),
    Key: key,
    Body: bytes,
    ContentLength: bytes.byteLength,
    ContentType: "application/octet-stream"
  }));
}
export async function createUploadUrl(key: string, contentType: string, contentLength: number, expiresIn = 300) {
  if (config.STORAGE_DRIVER === "local") throw new Error("LOCAL_UPLOAD_USES_API_ENDPOINT");
  const client = assertStorageConfigured();
  const command = new PutObjectCommand({ Bucket: bucketName(), Key: key, ContentType: contentType, ContentLength: contentLength });
  return getSignedUrl(client!, command, { expiresIn });
}
export async function verifyAndPromote(tempKey: string, acceptedKey: string, expectedSize: number, expectedSha256: string) {
  const client = assertStorageConfigured();
  let bytes: Buffer;
  if (config.STORAGE_DRIVER === "local") {
    bytes = await readLocalObject(tempKey);
  } else {
    const head = await client!.send(new HeadObjectCommand({ Bucket: bucketName(), Key: tempKey }));
    if (Number(head.ContentLength) !== expectedSize) throw new Error("OBJECT_SIZE_MISMATCH");
    const object = await client!.send(new GetObjectCommand({ Bucket: bucketName(), Key: tempKey }));
    if (!object.Body) throw new Error("OBJECT_BODY_MISSING");
    bytes = Buffer.from(await object.Body.transformToByteArray());
  }
  if (bytes.byteLength !== expectedSize) throw new Error("OBJECT_SIZE_MISMATCH");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== expectedSha256.toLowerCase()) throw new Error("OBJECT_HASH_MISMATCH");
  if (config.STORAGE_DRIVER === "local") {
    const target = localPath(acceptedKey);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: "wx" }).catch(async error => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await readFile(target);
      if (existing.byteLength !== expectedSize || createHash("sha256").update(existing).digest("hex") !== expectedSha256.toLowerCase()) {
        throw new Error("PROMOTED_OBJECT_VERIFICATION_FAILED");
      }
    });
    const accepted = await readFile(target);
    const promotedHash = createHash("sha256").update(accepted).digest("hex");
    if (accepted.byteLength !== expectedSize || promotedHash !== expectedSha256.toLowerCase()) throw new Error("PROMOTED_OBJECT_VERIFICATION_FAILED");
    await rm(localPath(tempKey), { force: true });
    return { size: accepted.byteLength, sha256: promotedHash };
  }
  // Make promotion retry-safe: B2 buckets retain object versions, so never
  // issue a second copy to an accepted key after a successful-but-uncommitted copy.
  try {
    const existingHead = await client!.send(new HeadObjectCommand({ Bucket: bucketName(), Key: acceptedKey }));
    if (Number(existingHead.ContentLength) !== expectedSize) throw new Error("PROMOTED_OBJECT_VERIFICATION_FAILED");
    const existingObject = await client!.send(new GetObjectCommand({ Bucket: bucketName(), Key: acceptedKey }));
    if (!existingObject.Body) throw new Error("PROMOTED_OBJECT_MISSING");
    const existingBytes = await existingObject.Body.transformToByteArray();
    const existingHash = createHash("sha256").update(existingBytes).digest("hex");
    if (existingBytes.byteLength !== expectedSize || existingHash !== expectedSha256.toLowerCase()) {
      throw new Error("PROMOTED_OBJECT_VERIFICATION_FAILED");
    }
    await client!.send(new DeleteObjectCommand({ Bucket: bucketName(), Key: tempKey }));
    return { size: existingBytes.byteLength, sha256: existingHash };
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    const name = (error as Error).name;
    if (status !== 404 && name !== "NotFound" && name !== "NoSuchKey") throw error;
  }
  const copySource = `/${bucketName()}/${tempKey.split("/").map(encodeURIComponent).join("/")}`;
  await client!.send(new CopyObjectCommand({
    Bucket: bucketName(), Key: acceptedKey, CopySource: copySource,
    MetadataDirective: "REPLACE", ContentType: "application/octet-stream"
  }));
  const accepted = await client!.send(new GetObjectCommand({ Bucket: bucketName(), Key: acceptedKey }));
  if (!accepted.Body) throw new Error("PROMOTED_OBJECT_MISSING");
  const promotedBytes = await accepted.Body.transformToByteArray();
  const promotedHash = createHash("sha256").update(promotedBytes).digest("hex");
  if (promotedBytes.byteLength !== expectedSize || promotedHash !== expectedSha256.toLowerCase()) {
    throw new Error("PROMOTED_OBJECT_VERIFICATION_FAILED");
  }
  await client!.send(new DeleteObjectCommand({ Bucket: bucketName(), Key: tempKey }));
  return { size: promotedBytes.byteLength, sha256: promotedHash };
}
export async function createDownloadUrl(key: string, expiresIn = 300) {
  if (config.STORAGE_DRIVER === "local") throw new Error("LOCAL_DOWNLOAD_USES_API_ENDPOINT");
  const client = assertStorageConfigured();
  return getSignedUrl(client!, new GetObjectCommand({ Bucket: bucketName(), Key: key }), { expiresIn });
}
export async function deleteObject(key: string) {
  const client = assertStorageConfigured();
  if (config.STORAGE_DRIVER === "local") return rm(localPath(key), { force: true });
  if (config.STORAGE_DRIVER === "b2") {
    // B2 buckets are versioned. Delete every version and delete marker by
    // VersionId so a successful cleanup means ciphertext bytes are purged,
    // not merely hidden behind a delete marker.
    const versions: { VersionId: string }[] = [];
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    do {
      const page = await client!.send(new ListObjectVersionsCommand({
        Bucket: bucketName(), Prefix: key, KeyMarker: keyMarker, VersionIdMarker: versionIdMarker
      }));
      for (const item of [...(page.Versions || []), ...(page.DeleteMarkers || [])]) {
        if (item.Key === key && item.VersionId) versions.push({ VersionId: item.VersionId });
      }
      keyMarker = page.IsTruncated ? page.NextKeyMarker || undefined : undefined;
      versionIdMarker = page.IsTruncated ? page.NextVersionIdMarker || undefined : undefined;
    } while (keyMarker || versionIdMarker);
    for (const version of versions) {
      await client!.send(new DeleteObjectCommand({ Bucket: bucketName(), Key: key, VersionId: version.VersionId }));
    }
    const remaining = await client!.send(new ListObjectVersionsCommand({ Bucket: bucketName(), Prefix: key }));
    if ([...(remaining.Versions || []), ...(remaining.DeleteMarkers || [])].some(item => item.Key === key)) {
      throw new Error("OBJECT_VERSION_DELETE_UNCONFIRMED");
    }
    return;
  }
  await client!.send(new DeleteObjectCommand({ Bucket: bucketName(), Key: key }));
}
export async function listStoredObjects(prefix: string, continuationToken?: string) {
  const client = assertStorageConfigured();
  if (config.STORAGE_DRIVER !== "local") {
    return client!.send(new ListObjectsV2Command({ Bucket: bucketName(), Prefix: prefix, ContinuationToken: continuationToken }));
  }
  const base = localPath(prefix);
  const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
  const objects = [];
  for (const entry of entries) {
    const file = path.join(base, entry.name);
    if (entry.isDirectory()) continue;
    const info = await stat(file);
    objects.push({ Key: path.relative(path.resolve(config.LOCAL_STORAGE_DIR), file).split(path.sep).join("/"), Size: info.size });
  }
  return { Contents: objects, IsTruncated: false };
}
