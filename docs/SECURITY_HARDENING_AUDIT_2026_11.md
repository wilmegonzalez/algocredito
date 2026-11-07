# Auditoría y hardening de seguridad — 2026-11-05

Producto 1.5.1, esquema principal 186. Solo local, con PostgreSQL desechable y rol de ejecución no
propietario sin BYPASSRLS. Sin producción, bases persistentes, migraciones, cambios de reglas económicas,
Billing/AlgoBack ni Admin. Clasificación de impacto y explotabilidad; referencias OWASP API Top 10 y ASVS.

## Matriz

| ID | Nivel | Hallazgo | Evidencia | Estado |
| --- | --- | --- | --- | --- |
| S-01 | P1 | API1 BOLA: con cartera asignada se leía de clientes ajenos el perfil de cumplimiento (PEP, riesgo, origen de fondos), afiliaciones, cuentas, ciclo de vida, historial de sucursal y la cola de revisión. | RED en `postgres-security-client-scope` | Corregido |
| S-02 | P1 | API1/API5: mismas rutas de escritura: archivar, restaurar, anonimizar, eliminar, preparar y revisar cumplimiento, afiliar, traslado de sucursal. | RED: archivar llegó a ejecutarse | Corregido |
| S-03 | P2 | Perfil, afiliaciones y cuentas de un cliente archivado sin el permiso de archivo. | RED | Corregido |
| S-04 | P2 | ASVS 2.2: sin límite de contraseñas fallidas por cuenta; solo por dirección. | Código; prueba de login real | Corregido |
| S-05 | P3 | `throw {status,message}` sin código se convertía en 500, incluido un 403 legítimo. | Barrido | Corregido |
| S-06 | P3 | `access-matrix` consultaba una columna inexistente: 500 siempre. | Barrido | Corregido |
| R-01 | P2 | Listado, detalle y subrecursos de Cuentas no aplicaban cartera asignada. | RED en `postgres-customer-accounts-integration` | Corregido en lecturas, autorizado por el propietario |
| R-08 | P2 | Operaciones por API (depósito, retiro, transferencia, reversos, pago, aprobar, ciclo de vida), apertura y bandejas `pending` no aplicaban cartera. | RED en `postgres-customer-accounts-integration` | Corregido, autorizado por el propietario |
| R-02 | P3 | Contabilidad ignora cartera; es institucional por decisión del propietario. | [Auditoría propia](ACCOUNTING_AUTHORIZATION_AUDIT_R02.md) | Corregido: 5 defectos de permiso y alcance; cierre por sucursal pendiente de decisión |
| R-03 | P3 | Borradores, recientes/favoritos y contexto de apertura pasan a memoria vinculada a la sesión; limpieza central y protección de escrituras tardías. | [Implementación y pruebas](../frontend/docs/BROWSER_DATA_PRIVACY.md) | GO técnico local: corregida la sincronización del nonce DPoP entre pestañas y al cambiar de empresa, sin cambios de backend. Chromium y WebKit 9/9 |
| R-04 | P3 | Enumeración: el registro responde 409 con correo existente; login con cuenta real hace más trabajo. | Lectura de código; tiempo no medido | Pendiente |
| R-05 | P3 | `shared/smtp-client.ts` no valida saltos de línea en direcciones. Sin vía demostrada; copia compartida con Admin. | Lectura de código | Pendiente, coordinar con Admin |
| R-06 | P3 | Los límites de intentos son por proceso: con varias instancias se multiplican. | Lectura de código | Residual conocido |
| R-07 | P3 | Readiness público expone versión y esquema. | Decisión previa documentada | Aceptado |

Sin P0 demostrado. Sin hallazgos en: acceso entre instituciones, SQL dinámico con entrada del usuario (revisión
por patrones), sumideros XSS del frontend, SSRF SMTP (incluye IPv4 mapeada), dependencias de producción (0).

## Correcciones

- `customers/client-scope.ts`: regla única de cartera, igual a la ficha; fuera de alcance responde 404. Aplicada en
  `client-compliance`, `client-lifecycle`, `accounts.service` (solo rutas de cliente) y `branches.service`.
- `auth/login-throttle.ts`: 30 fallos por identificador en 15 min, también para cuentas inexistentes y con la misma
  respuesta. No guarda el identificador en claro. Un atacante puede bloquear el acceso por contraseña de otro durante
  la ventana; quedan recuperación y llaves de acceso.
- `accounts/account-portfolio-scope.ts`: middleware en 34 rutas de lectura, más filtro en los listados de cuentas y de
  operaciones. Una cuenta es de la cartera si lo es un titular vigente; una transferencia, si lo es una de sus dos
  cuentas. Actúa antes del servicio y solo para usuarios limitados. También cubre los contextos previos a una operación.
- Mismo archivo, `accountWriteScope`: 37 rutas de escritura. Manda la cuenta de la que sale el dinero: el origen en la
  transferencia y el destino en su reverso. Con solo la otra cuenta en cartera se ve la operación, pero no se decide.
- Cinco bandejas filtran su consulta con la misma regla: retiros, transferencias, reversos de transferencia, pagos de
  préstamos y reversos de intereses. Mandatos de débito y sus excepciones ya aplicaban cartera.
- `accounts.service`: `openingContext` y `requestAccount` exigen el cliente en cartera.
- `error.middleware.ts`: 4xx controlado sin código conserva su estado. `users.service.ts`: columna correcta.

Ninguna fórmula, saldo, asiento ni allocation cambia. Sin migración. Quien no tiene `portfolio.assigned` ni es COLLECTOR
no nota nada. Quien lo es y además tiene permisos de Caja ya no opera cuentas fuera de su cartera: revisar esos roles.

## Reproducción

```bash
bash deployment/tests/security-sweep-local.test.sh
bash deployment/tests/postgres-complete.test.sh
```

`postgres-security-sweep` lee las rutas de `apiRouter`: una ruta nueva entra sola. Sustituye solo `requireAuth`, probado
en sus suites. `SECURITY_SWEEP_OUT=<archivo>` guarda el resultado por ruta.

## Resultados

Barrido: 1101 peticiones sobre todas las rutas; sin permisos 658 con 403 y ningún 2xx de negocio; otra institución sin
datos ajenos; ningún 5xx. Foco 19/19. PostgreSQL completo 1502/1502, 0 fallos, 0 omitidas (P0 y Financial E2E). Dos corridas
previas fallaron por pruebas nuevas, no por el producto: 1499/2 (elegía sin orden un pago sin anular) y 1499/3 (asignaba
cartera a un usuario no elegible como gestor, y eso arrastró el caso 12); corregidas sin tocar el código de producción.
R-08: RED `sin alcance de cartera: /accounts/withdrawals/:withdrawalId/approve`; integración GREEN 16/16 en 3 corridas.
Navegador: Cuentas Chromium 3/3 y WebKit 1/1; recorrido integral Chromium 2/2 y WebKit 1/1 (Chromium con copia temporal
de la configuración sin `channel`, porque Chrome no está instalado).
Backend 1171 pasan, 0 fallos, 231 omitidas (raíces PostgreSQL ejecutadas aparte y Dart). Arquitectura 5/5, tipos y build.
Separación de roles NOT RUN: el arnés exige Bash 4+ y esta Mac no lo tiene; no se cambiaron roles ni privilegios. Backend, foco y Cuentas en navegador se ejecutaron antes del último ajuste, que solo tocó una prueba. Frontend no cambió: no se repitió.

## Límites

El barrido usa identificadores reales solo de clientes y préstamos; en otras rutas el identificador es aleatorio, así
que esos recursos se apoyan en auditorías previas por módulo. Las mutaciones con cuerpo vacío paran en validación: las
de S-02 se prueban con cuerpos válidos, el resto no. MFA, llaves y recuperación se revisaron por muestreo y sus suites
pasan. Admin se revisó solo en lo que hay aquí (puente SQL); sus pruebas no se ejecutaron. No hubo pentest externo,
DAST ni revisión de configuración productiva.

En R-08, las rutas con identificador sin datos reales (reverso de intereses en el recorrido general) se apoyan en la
prueba directa de su suite. Una transferencia hacia una cuenta ajena sigue permitida si el origen es de la cartera, y la
búsqueda del destino muestra el nombre enmascarado. Quien pidió algo y perdió al cliente de su cartera ya no puede
cancelarlo: lo hace alguien sin la limitación. Sin prueba de un rol real de cajero con cartera: es decisión de configuración.
