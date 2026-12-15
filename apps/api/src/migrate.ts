import pg from "pg";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";

const migrationDirectory=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../migrations");
const migrations=[
  "001_stage1a.sql",
  "002_google_registration.sql",
  "003_stage1b_user_keys.sql",
  "004_stage2_transfer_foundation.sql",
  "005_cleanup_job_idempotency.sql",
  "006_qr_device_linking.sql"
];

const pool=new pg.Pool({
  connectionString:config.DATABASE_URL,
  max:1,
  ssl:process.env.DATABASE_SSL==="true"?{rejectUnauthorized:true}:undefined
});
const client=await pool.connect();
try{
  await client.query(`CREATE TABLE IF NOT EXISTS raven_schema_migrations(
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  for(const file of migrations){
    await client.query("BEGIN");
    try{
      // Transaction-scoped advisory lock works with Neon pooled connections.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('raven_schema_migrations'))");
      const exists=await client.query("SELECT 1 FROM raven_schema_migrations WHERE version=$1",[file]);
      if(exists.rowCount){
        await client.query("COMMIT");
        continue;
      }
      const sql=await readFile(path.resolve(migrationDirectory,file),"utf8");
      console.log("Applying Raven migration:",file);
      await client.query(sql);
      await client.query("INSERT INTO raven_schema_migrations(version) VALUES($1)",[file]);
      await client.query("COMMIT");
    }catch(error){
      await client.query("ROLLBACK");
      throw error;
    }
  }
  console.log("Raven database migrations are up to date.");
}finally{
  client.release();
  await pool.end();
}
