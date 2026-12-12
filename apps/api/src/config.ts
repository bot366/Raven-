import { z } from "zod";
const schema=z.object({
 NODE_ENV:z.enum(["development","test","production"]).default("development"),
 PORT:z.coerce.number().int().min(1).max(65535).default(4000),
 TRUST_PROXY:z.string().optional().default(""),
 DATABASE_URL:z.string().min(1), APP_ORIGIN:z.string().url(),
 SESSION_TTL_DAYS:z.coerce.number().int().min(1).max(30).default(7),
 SESSION_IDLE_TTL_HOURS:z.coerce.number().int().min(1).max(168).default(24),
 RESEND_API_KEY:z.string().optional().default(""),
 MAIL_FROM:z.string().min(3).default("Raven Works <no-reply@example.com>"),
 WEB_APP_URL:z.string().url(), RAVEN_ADMIN_EMAIL:z.string().email().optional().default(""),
 RAVEN_ADMIN_BOOTSTRAP_SECRET:z.string().optional().default("")
});
const parsed=schema.safeParse(process.env);
if(!parsed.success) throw new Error("Invalid environment configuration: "+parsed.error.issues.map(x=>x.path.join(".")).join(", "));
if(parsed.data.NODE_ENV==="production"){
 if(!parsed.data.RESEND_API_KEY)throw new Error("RESEND_API_KEY is required in production.");
 const sender=parsed.data.MAIL_FROM.match(/<([^<>]+)>/)?.[1]??parsed.data.MAIL_FROM;
 if(!process.env.MAIL_FROM?.trim()||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)||/example\.(com|net|org)/i.test(sender))throw new Error("MAIL_FROM must be explicitly configured with a valid address on your verified sending domain in production.");
}
export const config=parsed.data;
export const isProduction=config.NODE_ENV==="production";
