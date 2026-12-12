import { createHash,randomBytes,timingSafeEqual,randomUUID } from "node:crypto";
import argon2 from "argon2";
export const hashToken=(token:string)=>createHash("sha256").update(token,"utf8").digest("hex");
export const createToken=()=>randomBytes(32).toString("base64url");
export const newId=()=>randomUUID();
export function constantTimeEqual(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
export function validatePassword(p:string):string|null{
 if(p.length<12)return "Use at least 12 characters.";
 if(p.length>128)return "Password must be 128 characters or fewer.";
 if(!/[a-z]/.test(p)||!/[A-Z]/.test(p)||!/[0-9]/.test(p))return "Include lowercase, uppercase and a number.";
 return null;
}
export const hashPassword=(p:string)=>argon2.hash(p,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
export async function verifyPassword(hash:string,p:string){try{return await argon2.verify(hash,p,{type:argon2.argon2id});}catch{return false;}}
