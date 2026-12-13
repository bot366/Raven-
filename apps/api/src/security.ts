import { createHash, randomBytes, timingSafeEqual, randomUUID } from "node:crypto";

export const hashToken = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");
export const createToken = () => randomBytes(32).toString("base64url");
export const newId = () => randomUUID();

export function constantTimeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
