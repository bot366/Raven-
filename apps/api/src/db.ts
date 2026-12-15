import pg from "pg";
import { config } from "./config.js";
export const pool=new pg.Pool({connectionString:config.DATABASE_URL,max:10,idleTimeoutMillis:30000,connectionTimeoutMillis:5000,ssl:process.env.DATABASE_SSL==="true"?{rejectUnauthorized:true}:undefined});
export async function transaction<T>(work:(client:pg.PoolClient)=>Promise<T>):Promise<T>{
 const client=await pool.connect();
 try{await client.query("BEGIN");const value=await work(client);await client.query("COMMIT");return value;}
 catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
}
