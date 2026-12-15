import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TRUST_PROXY: z.string().optional().default(""),
  DATABASE_URL: z.string().min(1),
  APP_ORIGIN: z.string().url(),
  WEB_APP_URL: z.string().url(),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  SESSION_IDLE_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  GOOGLE_CLIENT_ID: z.string().optional().default(""),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(""),
  GOOGLE_REDIRECT_URI: z.string().url().optional().default("http://localhost:4000/api/v1/auth/google/callback"),
  RAVEN_ADMIN_EMAIL: z.string().email().optional().default(""),
  B2_REGION: z.string().trim().optional().default(""),
  B2_ENDPOINT: z.string().trim().optional().default(""),
  B2_KEY_ID: z.string().trim().optional().default(""),
  B2_APPLICATION_KEY: z.string().trim().optional().default(""),
  B2_BUCKET: z.string().trim().optional().default(""),
  R2_ACCOUNT_ID: z.string().optional().default(""),
  R2_ACCESS_KEY_ID: z.string().optional().default(""),
  R2_SECRET_ACCESS_KEY: z.string().optional().default(""),
  R2_BUCKET: z.string().optional().default(""),
  STORAGE_DRIVER: z.enum(["local", "b2", "r2"]).default("local"),
  LOCAL_STORAGE_DIR: z.string().min(1).default("./var/raven-objects")
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  throw new Error("Invalid environment configuration: " + parsed.error.issues.map(x => x.path.join(".")).join(", "));
}
if (parsed.data.NODE_ENV === "production") {
  if (!parsed.data.GOOGLE_CLIENT_ID || !parsed.data.GOOGLE_CLIENT_SECRET) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required in production.");
  }
  if (!process.env.GOOGLE_REDIRECT_URI?.trim() || !parsed.data.GOOGLE_REDIRECT_URI.startsWith("https://")) {
    throw new Error("GOOGLE_REDIRECT_URI must be explicitly configured as an HTTPS callback URL in production.");
  }
  if (parsed.data.STORAGE_DRIVER === "b2" && (
    !parsed.data.B2_REGION || !parsed.data.B2_KEY_ID || !parsed.data.B2_APPLICATION_KEY || !parsed.data.B2_BUCKET
  )) {
    throw new Error("B2_REGION, B2_KEY_ID, B2_APPLICATION_KEY and B2_BUCKET are required when STORAGE_DRIVER=b2.");
  }
  if (parsed.data.B2_ENDPOINT && !parsed.data.B2_ENDPOINT.startsWith("https://")) {
    throw new Error("B2_ENDPOINT must use HTTPS.");
  }
  if (parsed.data.STORAGE_DRIVER === "r2" && (
    !parsed.data.R2_ACCOUNT_ID || !parsed.data.R2_ACCESS_KEY_ID || !parsed.data.R2_SECRET_ACCESS_KEY || !parsed.data.R2_BUCKET
  )) {
    throw new Error("R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET are required when STORAGE_DRIVER=r2.");
  }
  if (parsed.data.STORAGE_DRIVER === "local" && !parsed.data.LOCAL_STORAGE_DIR.startsWith("/")) {
    throw new Error("LOCAL_STORAGE_DIR must be an absolute path in production; attach a persistent disk.");
  }
}

export const config = parsed.data;
export const isProduction = config.NODE_ENV === "production";
