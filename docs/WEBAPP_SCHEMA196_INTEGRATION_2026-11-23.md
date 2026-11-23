# Consolidación local de WebApp y Admin con esquema 196

**GO técnico local**. WebApp 1.5.14, principal 196, Admin 1.5.5 y su esquema
independiente 004. Trabajo sin commits, cambios a bases persistentes, builds
productivos ni despliegues.

## Integración

- Caja ya contenía el historial paginado del worktree, la interfaz más reciente
  de arqueos y bóveda y la guarda 195. Se preservaron sus controles, fixtures,
  estilos compartidos y el foco accesible de los diálogos.
- Se incorporaron excepciones, revisión, notas y señales de posibles cobros
  duplicados desde Pagos y Conciliación, y las consultas por alcance del
  expediente Cliente 360°. Se integró Evaluación Crediticia con su historial
  196. `CustomersApiService` conserva la consulta de garantías de Cliente 360°
  y delega el listado de préstamos al servicio que usa Evaluación.
- Se unieron los cambios documentales y se registraron las etiquetas del evento
  de evaluación y de su guarda de inmutabilidad. La prueba de privilegios
  consulta el rol runtime incluso en el arnés que prepara datos como dueño.
- Los archivos y hashes certificados de 195 y 196 se mantuvieron intactos.
  El catálogo vigente apunta a 196 y conserva el historial. Los worktrees y
  los archivos ajenos a la consolidación conservaron sus cambios.
- Admin admite 184–196 y rechaza 197 y contratos desconocidos. El puente queda
  sin permisos de lectura o escritura sobre evaluaciones. La provisión de
  Admin revoca también el EXECUTE que PostgreSQL restaura por defecto para
  PUBLIC sobre el helper 196. La validación detecta un grant por columna.

## Evidencia sobre el árbol consolidado

| Prueba | Resultado |
| --- | --- |
| Frontend `npm run verify` y Chrome Headless | PASS, 1983/1983 |
| Backend TypeScript y unitarias | PASS, 1191 aprobadas, 257 raíces PostgreSQL omitidas en la ejecución unitaria |
| PostgreSQL canónico, P0 y Financial E2E | 1722 aprobadas, 0 fallos, 10 omitidas por requisitos del arnés o volumen opcional |
| PostgreSQL extendido de Cuentas | 36/36; cubre las nueve omisiones de Cuentas. Queda el ensayo opcional de volumen SoD |
| Playwright WebApp | Chromium 18/18 y WebKit 9/9 entre Caja, Conciliación, Cliente, Evaluación, Garantías y Ahorros |
| Instalación y actualización | Instalación limpia 196, rutas 194→195→196 y 195→196, historial desde 1/2, idempotencia, huellas, rollback y restauración PASS |
| Admin y principal consolidados | PostgreSQL/HTTP/CLI 28/28 en 194, 28/28 en 195 y 30/30 en 196; restauración del par PASS en los tres |
| Admin independiente, Linux desechable | 65/65 con MFA, Passkeys, elegibilidad, dos identidades y custodio Unix real |
| C-07, SoD, RBAC en el árbol compuesto | 35 aprobadas, 1 prueba opcional de volumen omitida |

El E2E cruzado crea una solicitud con su evaluación, abre Cliente 360° y
recupera las versiones desde el préstamo enlazado. El recorrido
extendido de Ahorros agotó el tiempo en la primera ejecución WebKit concurrente;
pasó al repetir la misma prueba de forma aislada. La ejecución Admin nativa
llegó a la prueba que exige Linux. Esa prueba y el resto pasaron en el arnés
Linux posterior. El emparejamiento de manifiestos 1.5.14/1.5.5 se probó con
fixtures. La preparación de paquetes y liberación productiva son etapas
posteriores.

[Trabajo de Evaluación](../frontend/docs/CREDIT_ASSESSMENT.md) ·
[Conciliación](../backend/docs/RECONCILIATION_EXCEPTIONS_2026-11-23.md) ·
[Caja 195](../backend/docs/cash/AUDIT_CLOSURE_GUARD_2026-11-22.md)
