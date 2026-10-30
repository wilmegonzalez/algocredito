import pg, { type PoolClient, type QueryResultRow } from 'pg';
import { acquireClient, isDatabaseUnavailable, pool as integrationPool, withTenant } from '../core/database/connection.js';

/** Identidades/sesiones/solicitudes/auditoría viven exclusivamente en algocredito_admin. */
export const pool = new pg.Pool({connectionString:process.env.ADMIN_DATABASE_URL,max:Number(process.env.ADMIN_DB_POOL_MAX??4),connectionTimeoutMillis:5000,application_name:'algocredito-admin'});
pool.on('error',(error:Error & {code?:string})=>{
 console.error(JSON.stringify({level:'error',event:'admin.database_idle_error',code:error.code??'ADMIN_DATABASE_UNAVAILABLE'}));
});
const administrativeClients = new WeakSet<PoolClient>();
export const isAdminClient=(client:PoolClient)=>administrativeClients.has(client);
export async function adminTx<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
 const client=await pool.connect();administrativeClients.add(client);let broken:Error|undefined;
 try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result;}
 catch(error){await client.query('ROLLBACK').catch(()=>{});if(isDatabaseUnavailable(error))broken=error instanceof Error?error:new Error('Conexión perdida');throw error;}
 finally{administrativeClients.delete(client);client.release(broken);}
}
export function adminQuery<Row extends QueryResultRow=QueryResultRow>(statement:string,values:unknown[]=[]){return pool.query<Row>(statement,values);}
/** Puente autorizado: otra credencial, solo base principal y concesiones administrativas explícitas. */
export function integrationQuery<Row extends QueryResultRow=QueryResultRow>(statement:string,values:unknown[]=[]){return integrationPool.query<Row>(statement,values);}
export async function integrationTx<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
 const client=await acquireClient();let broken:Error|undefined;
 try{await client.query('BEGIN');await client.query("SELECT set_config('app.tenant_id','',true)");const result=await work(client);await client.query('COMMIT');return result;}
 catch(error){await client.query('ROLLBACK').catch(()=>{});if(isDatabaseUnavailable(error))broken=error instanceof Error?error:new Error('Conexión perdida');throw error;}
 finally{client.release(broken);}
}
export function adminWithTenant<T>(tenantId:string,work:(client:PoolClient)=>Promise<T>,options?:{readOnlySnapshot?:boolean}){return withTenant(tenantId,work,options);}
export async function closeAdminDatabase(){await pool.end();}
