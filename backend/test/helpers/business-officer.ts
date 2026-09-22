import type { PoolClient } from 'pg';

/**
 * Nombra Oficial de negocios a un usuario dentro de una prueba.
 *
 * Desde la migración 070, recibir clientes o préstamos exige la función
 * operativa, no un rol ni un permiso. Los datos de prueba que asignan
 * cartera tienen que nombrar al oficial igual que lo haría la empresa; si no,
 * la barrera de PostgreSQL los rechaza, que es exactamente lo que debe
 * hacer.
 *
 * Las sucursales autorizadas no hacen falta aquí: el disparador
 * `assign_main_branch_to_member_044` ya asigna la sucursal principal al
 * crear la membresía.
 */
export async function makeBusinessOfficer(
  client: PoolClient,
  input: { tenantId: string; userId: string; assignedBy: string }
): Promise<void> {
  await client.query(
    `INSERT INTO business_officer_assignments (
       tenant_id, officer_user_id, status, reason, assigned_by
     ) VALUES ($1, $2, 'ACTIVE', 'Alta de Oficial de negocios en pruebas.', $3)
     ON CONFLICT DO NOTHING`,
    [input.tenantId, input.userId, input.assignedBy]
  );
}
