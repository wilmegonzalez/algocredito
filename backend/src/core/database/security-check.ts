import { config } from '../config/environment.js';
import { pool } from './connection.js';

export async function assertDatabaseSecurity(): Promise<void> {
  const protectedTables = [
    'roles', 'access_schedules', 'access_schedule_exceptions',
    'auth_sessions', 'auth_refresh_tokens', 'dpop_proofs',
    'subscriptions', 'clients', 'loans', 'installments',
    'payments', 'payment_allocations', 'audit_logs',
    'notification_event_settings', 'notification_outbox', 'notifications',
    'notification_user_preferences',
    'mobile_push_devices', 'notification_push_deliveries',
    'collection_goals', 'collection_goal_portfolio_snapshots',
    'collection_goal_progress_snapshots',
    'portfolio_rate_snapshot_runs', 'portfolio_rate_snapshot_loans',
    'subscription_trial_periods', 'internal_platform_idempotency',
    'subscription_purchase_intents', 'subscription_purchase_events',
    'algoback_tenant_links', 'algoback_subscription_links', 'algoback_operations',
    'subscription_entitlement_snapshots'
  ];
  const [roleResult, rlsResult] = await Promise.all([
    pool.query(
      `SELECT rolsuper, rolbypassrls
       FROM pg_roles
       WHERE rolname = current_user`
    ),
    pool.query(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
      [protectedTables]
    )
  ]);

  const role = roleResult.rows[0];
  const unsafeRole = Boolean(role?.rolsuper || role?.rolbypassrls);
  const tableSecurity = new Map(
    rlsResult.rows.map((row) => [
      row.relname,
      Boolean(row.relrowsecurity && row.relforcerowsecurity)
    ])
  );
  const unprotectedTables = protectedTables.filter((table) => !tableSecurity.get(table));
  const problems = [
    ...(unsafeRole ? ['el usuario de la aplicación puede omitir RLS'] : []),
    ...(unprotectedTables.length
      ? [`RLS no está forzado en: ${unprotectedTables.join(', ')}`]
      : [])
  ];

  if (!problems.length) return;
  const message = `Configuración multitenant insegura: ${problems.join('; ')}.`;
  if (config.NODE_ENV === 'production') {
    throw new Error(message);
  }
  console.warn(message);
}
