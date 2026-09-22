# Diseño multi-tenant de AlgoCredito

Este documento detalla el modelo de datos multi-tenant. La visión completa,
los límites entre módulos y el roadmap se mantienen en
[`../algocredito-backend/docs/ARQUITECTURA_PLATAFORMA.md`](../algocredito-backend/docs/ARQUITECTURA_PLATAFORMA.md).

## Identidades y empresas

`users` guarda la identidad global: nombre, correo, contraseña cifrada y estado.
El correo es único en toda la plataforma.

`organizations` representa cada empresa que contrata AlgoCredito.
También guarda su identidad comercial y sus políticas tipadas: requisitos de
clientes, rango autorizado de préstamos, tasa y frecuencia predeterminadas y
si permite abonos directos a capital.

`memberships` relaciona una identidad con una empresa y contiene:

- `tenant_id`: empresa.
- `user_id`: identidad.
- `role`: valor técnico compatible (`OWNER`, `ADMIN`, `COLLECTOR`, `VIEWER` o
  `CUSTOM`).
- `role_id`: referencia al rol configurable de la empresa.
- `preferred_session_duration_minutes`: duración elegida por ese usuario para
  esa empresa; nunca puede superar el máximo empresarial.
- `is_active`: permite retirar el acceso inmediatamente.

Una persona puede pertenecer a varias empresas sin duplicar su contraseña.

## Roles y permisos

`roles` pertenece a una sola empresa mediante `tenant_id`. Cada rol contiene
un nombre, descripción y una lista de permisos granulares. Los roles base se
crean por empresa; `Propietario` es inmutable y no se elimina. Solo puede
traspasarse a otra membresía activa mediante una transacción que convierte al
propietario anterior en Administrador y garantiza un único propietario.

## Datos financieros

Clientes, préstamos, cuotas, pagos, asignaciones, auditoría y suscripción
incluyen `tenant_id`. Las claves únicas también incorporan el tenant, por
ejemplo:

```sql
UNIQUE (tenant_id, document_number)
UNIQUE (tenant_id, loan_number)
UNIQUE (tenant_id, receipt_number)
```

Las claves foráneas compuestas garantizan que un cliente, préstamo, pago o
usuario operativo pertenezca a la misma empresa.

Cada préstamo guarda además su propia `currency`. Ese valor es una fotografía
de la moneda contractual al momento de crearlo y no cambia cuando la empresa
modifica su moneda predeterminada. Cada pago guarda la misma moneda y una clave
foránea compuesta impide que difiera de la de su préstamo. Los saldos con
monedas distintas se agrupan por código; nunca se suman DOP, USD y EUR en un
único total.

`clients.approval_status` mantiene el flujo
`PENDING_APPROVAL`/`APPROVED`/`REJECTED`/`RETURNED_FOR_CORRECTION` separado de
`clients.status`, que continúa indicando si un cliente aprobado está activo.
`created_by`, `reviewed_by` y `assigned_to` usan claves foráneas compuestas con
el tenant. Los préstamos heredan la asignación y los cobradores con
`portfolio.assigned` solo reciben filas vinculadas a su usuario.

Cada pago puede guardar una `idempotency_key` UUID y una huella SHA-256 del
contenido. La unicidad por tenant y un bloqueo transaccional permiten
sincronizar reintentos offline sin duplicar saldos. El pago conserva además el
usuario receptor, dispositivo, fecha de registro, ubicación opcional y
referencias de evidencias.

## Prueba y suscripción

La prueba se crea con `trial_ends_at = now() + interval '14 days'`. Antes de
cualquier escritura, el backend compara esa marca con
`CURRENT_TIMESTAMP`. Al vencer, cambia el estado a `PAST_DUE` y responde
`402 SUBSCRIPTION_READ_ONLY`; los endpoints de consulta permanecen
disponibles. Un plan `ACTIVE` solo habilita escritura si su precio mensual es
mayor que cero y su período no ha vencido.

El plan pagado más económico se obtiene de `plans`, no se fija en el
frontend. La activación automática debe realizarse desde un webhook firmado de
la pasarela seleccionada; nunca debe aceptarse un estado `ACTIVE` enviado por
el navegador.

## Seguridad

El JWT contiene `userId`, `tenantId`, `membershipId` y el rol. En cada petición
el backend verifica que usuario, empresa y membresía sigan activos y obtiene
nuevamente desde PostgreSQL el rol y sus permisos efectivos.

Cada usuario tiene una `auth_version`. Al restablecer o cambiar su contraseña
esa versión aumenta, por lo que todas las cookies emitidas anteriormente dejan
de ser válidas. `must_change_password` obliga a completar el cambio antes de
usar los endpoints operativos.

Cada empresa parte de un máximo de sesión de 4 horas y puede configurarlo entre
1 y 8 horas. Cada usuario elige su preferencia dentro de ese límite. El token
vence en el primero de estos momentos: duración individual, máximo técnico del
servidor o cierre del horario empresarial.

El horario semanal se almacena con días ISO (lunes = 1, domingo = 7), hora
inicial, hora final y la zona horaria de la empresa. El backend lo vuelve a
consultar en cada petición. Por ello, una cookie o un token copiado a Postman
también queda bloqueado fuera de horario.

`auth_sessions` convierte los JWT en credenciales revocables. El JWT incorpora
un `sessionId` y el claim estándar `jti`; ambos deben coincidir con una fila
activa de la empresa, usuario y membresía correctos. La fila guarda emisión,
vencimiento, última actividad, IP y agente del dispositivo, pero nunca guarda
el JWT completo.

El cierre de sesión marca `revoked_at` y `revoked_reason`. El middleware
consulta esta tabla en cada petición, de modo que un JWT copiado deja de
funcionar inmediatamente después de ser revocado. Los registros vencidos o
revocados se conservan temporalmente y se eliminan después de 30 días.

El perfil personal puede modificarse sin permisos administrativos. Cambiar el
correo exige la contraseña actual, aumenta `auth_version` e invalida las demás
sesiones. Los cambios de perfil, políticas e intentos de acceso se escriben en
la auditoría de la empresa activa.

Dentro de cada transacción el backend configura:

```sql
SELECT set_config('app.tenant_id', 'UUID-DEL-TENANT', true);
```

PostgreSQL aplica Row-Level Security y sólo permite filas del tenant activo.
Además, cada consulta del backend filtra explícitamente por `tenant_id`.

Desde la migración 135 toda política lee la sesión **una vez por consulta**,
con la variable dentro de una subconsulta escalar; escrita como expresión
directa, `current_setting` se evaluaba en cada fila y multiplicaba por seis o
por doce el coste de un recorrido completo. Toda tabla nueva sigue esta forma:

```sql
ALTER TABLE ejemplo ENABLE ROW LEVEL SECURITY;
ALTER TABLE ejemplo FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ejemplo
  USING (tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid));
-- Solo si la tabla tiene sucursal:
CREATE POLICY branch_scope_restriction ON ejemplo AS RESTRICTIVE
  USING (
    (SELECT COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true')
    OR (SELECT COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true')
    OR branch_id = ANY(((SELECT COALESCE(string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ',')::uuid[], '{}'::uuid[])))::uuid[])
  );
```

La verificación 135 rechaza cualquier política que vuelva a la forma
anterior o que llame a `branch_scope_allows_043`. Medición y detalles en
`outputs/algocredito-backend/docs/DATABASE_PERFORMANCE.md`.

## Cambio de empresa

Cuando una cuenta tiene varias membresías, el inicio de sesión devuelve la lista
de empresas permitidas. El usuario elige una y el backend emite un JWT nuevo
para esa membresía. El frontend también permite cambiar de empresa desde el
encabezado.
