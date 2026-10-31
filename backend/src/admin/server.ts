import './bootstrap-env.js';
import {platformMailMode} from '../shared/platform-mail.js';
import type { Server } from 'node:http';
import { closeDatabase } from '../core/database/connection.js';
import { createAdminApp } from './app.js';
import { loadAdminConfig } from './config.js';
import { adminQuery,integrationQuery,closeAdminDatabase } from './db.js';

/**
 * AlgoCrédito Admin: proceso independiente del API público. Escucha solo en
 * loopback; en despliegue privado el único listener de red es el Nginx del
 * vhost administrativo, filtrado por ADMIN_ALLOWED_CIDRS. Si el panel cae, las
 * operaciones de las empresas no dependen de él.
 */
const config = loadAdminConfig();
platformMailMode(); // El correo simulado nunca se permite en producción.

async function assertDatabaseRole(): Promise<void> {
  const row = (await adminQuery(`SELECT current_user AS role,r.rolsuper,r.rolbypassrls,r.rolcreaterole,r.rolcreatedb,
      (SELECT max(version) FROM admin_schema_migrations)::int AS schema,
      EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS memberships,
      EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND pg_has_role(current_user,datdba,'MEMBER')) AS owns_database,
      EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND pg_has_role(current_user,c.relowner,'MEMBER')) AS owns_objects,
      has_table_privilege('public.platform_admin_users','SELECT') AS can_read_admins
    FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
  if (!row) throw new Error('No se pudo identificar el rol PostgreSQL del panel.');
  if (row.rolsuper || row.rolbypassrls || row.rolcreaterole || row.rolcreatedb || row.owns_objects || row.owns_database || row.memberships) {
    throw new Error('El rol PostgreSQL del panel debe ser técnico y sin privilegios elevados ni propiedad de objetos.');
  }
  if(row.schema!==3)throw new Error('El panel requiere la base administrativa independiente, schema3.');
  if(!process.env.ADMIN_INTEGRATION_DATABASE_URL)throw new Error('Falta ADMIN_INTEGRATION_DATABASE_URL para el puente limitado.');
  const integration=(await integrationQuery(`SELECT current_user AS role,r.rolsuper,r.rolbypassrls,r.rolcreaterole,r.rolcreatedb,EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND pg_has_role(current_user,datdba,'MEMBER')) AS owns_database,(SELECT max(version) FROM schema_migrations)::int AS schema,EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND pg_has_role(current_user,relowner,'MEMBER')) AS owns_objects,EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS memberships,has_database_privilege(current_user,$1,'CONNECT') AS cross_connect FROM pg_roles r WHERE rolname=current_user`,[new URL(process.env.ADMIN_DATABASE_URL!).pathname.slice(1)])).rows[0];
  if(!integration||integration.schema!==180||integration.rolsuper||integration.rolbypassrls||integration.rolcreaterole||integration.rolcreatedb||integration.owns_objects||integration.owns_database||integration.memberships||integration.cross_connect)throw new Error('El puente requiere schema180, rol limitado y sin CONNECT a la base administrativa.');
  const reverse=(await adminQuery("SELECT has_database_privilege(current_user,$1,'CONNECT') AS allowed",[new URL(process.env.ADMIN_INTEGRATION_DATABASE_URL).pathname.slice(1)])).rows[0];
  if(!reverse||reverse.allowed)throw new Error('El runtime administrativo no debe poder conectarse a la base principal.');
  if (!row.can_read_admins) throw new Error('El rol del panel no tiene los privilegios de admin-privileges.sql.');
}

let server: Server | undefined;
async function main(): Promise<void> {
  await assertDatabaseRole();
  const app = createAdminApp(config);
  server = app.listen(config.ADMIN_PORT, config.ADMIN_BIND_HOST, () => {
    console.log(JSON.stringify({ level: 'info', event: 'admin.listening', host: config.ADMIN_BIND_HOST, port: config.ADMIN_PORT,
      mode: config.ADMIN_DEPLOYMENT_MODE, allowedCidrs: config.allowedCidrs.map((cidr) => cidr.text) }));
  });
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;
}

async function shutdown(signal: string): Promise<void> {
  console.log(JSON.stringify({ level: 'info', event: 'admin.shutdown', signal }));
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  await Promise.all([closeDatabase(),closeAdminDatabase()]);
  process.exit(0);
}
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });

main().catch((error: unknown) => {
  console.error(JSON.stringify({ level: 'fatal', event: 'admin.start_failed', message: (error as Error).message }));
  process.exit(1);
});
