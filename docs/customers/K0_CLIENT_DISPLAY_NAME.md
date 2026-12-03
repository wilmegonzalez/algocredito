# K0 — Nombre visible del cliente — 2026-11-25

Fase K0 de la [arquitectura de clientes empresariales](BUSINESS_CLIENTS_KYB_ARCHITECTURE.md). Solo prepara el código:
no hay clientes empresariales, migración, versión ni cambios en Financial Core o Billing Core.

## Qué cambia

Antes, cada consulta componía el nombre del cliente con `first_name` y `last_name`, en cinco variantes (`trim(a||' '||b)`,
`a||' '||b`, `concat_ws`, búsquedas y `nullif(btrim(...))`). Ahora hay una sola fuente:

| Capa | Pieza | Uso |
| --- | --- | --- |
| SQL | `clientNameSql(alias)` en `backend/src/shared/client-display-name.ts` | Nombre en consultas: `btrim(alias.first_name \|\| ' ' \|\| alias.last_name)` |
| SQL | `clientSearchTextSql(alias)` | Texto de búsqueda: nombre más documento |
| Node | `clientDisplayName({ firstName, lastName })` | Nombre compuesto en servicios (comprobantes, alertas, avisos) |
| Angular | `clientDisplayName(...)` y pipe `clientName` en `frontend/src/app/shared/format/client-name.ts` | Pantallas |

En K1 basta con cambiar la expresión de esas piezas por `display_name` (o una rama por `party_type`). Ningún módulo compone
el nombre por su cuenta.

Alcance: unas 160 expresiones en unos 50 archivos del backend. Incluye Clientes, Préstamos, Pagos, Caja, Cuentas de ahorro
(depósitos, retiros, transferencias, débitos, intereses, comisiones, estados de cuenta), Cobranza y mora, Contabilidad,
Reportes y su catálogo, exportaciones, contratos, búsqueda global, panel, metas, geolocalización, fiscal, comunicaciones y
auditoría. En el frontend, 14 plantillas y 13 archivos TypeScript.

## Qué se conserva

- **Resultado**: con nombres válidos (el schema los exige no nulos y recortados) el texto es idéntico al anterior.
  La única diferencia: un dato heredado con espacios sobrantes ya no los muestra.
- **Documentos emitidos**: contratos, recibos y estados de cuenta siguen leyendo su snapshot; nada se recalcula.
- **API**: no cambia ningún campo ni forma de respuesta. Los campos separados (`firstName`, `lastName`,
  `holderFirstName`…) se mantienen para WebApp, Mobile y Admin.
- **Orden y rendimiento**: los `ORDER BY last_name, first_name` no se tocan; siguen usando
  `idx_clients_tenant_name`. Las búsquedas usan la misma forma de `concat_ws`/`ILIKE` que antes.
- **Seguridad**: RBAC, RLS, SoD, cartera y alias de las consultas no cambian: solo cambia la expresión del nombre.

## Fuera de K0, a propósito

- Nombres de garantes, empleados, nómina y usuarios: no son clientes.
- `maskName` de transferencias y las iniciales del avatar de Clientes: son presentaciones de persona y se revisan en K1.
- `backend/src/modules/compliance/*`, `customers/client-compliance.service.ts` y `compliance/screening.page.html`: los
  modifican C2/C3 en curso y no se tocaron.
- Formularios de alta y edición: siguen pidiendo nombre y apellido. Crear empresas es K1.

## Pruebas

| Prueba | Resultado |
| --- | --- |
| `backend/test/client-display-name.test.ts`: helpers, guardia contra composiciones a mano y guardia contra `"${clientNameSql(...)}"` sin interpolar | 3/3 |
| `backend/test/postgres-client-display-name.test.ts`: tildes, nombres compuestos, anonimizados y espacios heredados; igualdad con las variantes anteriores con el rol runtime | 1/1 |
| `frontend/src/app/shared/format/client-name.spec.ts` | 3/3 |
| Frontend completo | 1997/1999; los 2 fallos son de `AppShellComponent` por el menú de Cumplimiento (C2/C3) |
| Backend unitario | 1196 PASS / 4 FAIL / 261 SKIP; los 4 fallos son de C2/C3 |
| TypeScript backend y frontend (app y spec) | PASS |
| E2E Préstamos (contratos, recibos, listados, responsive) Chromium y WebKit | 38 PASS / 1 FAIL cada uno; el fallo es el grupo nuevo «CUMPLIMIENTO» del menú (C2/C3) |
| PostgreSQL completo | 1740 PASS / 8 FAIL / 10 SKIP |

El PostgreSQL completo encontró un defecto real de K0. En la búsqueda global, `fold("${clientNameSql('customer')}")` quedó
como texto entre comillas y no se interpolaba, así que buscar clientes, préstamos y cobros daba un error de sintaxis SQL.
Está corregido (`fold(clientNameSql('customer'))`) y la nueva guardia impide que se repita. Las suites de búsqueda global
y de numeración de préstamos **no se volvieron a ejecutar** después de la corrección: el propietario pidió dejar de
correr suites PostgreSQL. Los otros fallos de PostgreSQL son de la suite C1, por reglas de designación que cambiaron en
sesiones de Cumplimiento.

El 2026-11-25 fallaban cuatro pruebas unitarias del backend ajenas a K0, por trabajo en curso de C2/C3: migración 199 no
repetible, permisos `compliance.screening.*` y el conteo de permisos de `compliance-foundation.test.ts`. También fallaban
dos pruebas de `AppShellComponent` por rutas y menú de Cumplimiento. K0 no toca esos archivos.

## Preparación para K1

- Añadir `party_type` y `display_name` (o una rama por tipo) en una migración coordinada con la numeración de C3.
- Sustituir la expresión de `clientNameSql`/`clientSearchTextSql` y del pipe; la guardia impide nuevas composiciones a mano.
- Revisar en K1 el orden por nombre, las iniciales, `maskName` y los formularios.
