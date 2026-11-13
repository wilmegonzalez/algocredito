> Actualización191,2026-11-13: la recuperación incorpora un único reintento manual
> controlado autorizado; el seguimiento anterior y los cobros en Pagos se conservan.
> [Contrato vigente, permisos y pruebas](AUTODEBIT_MANUAL_RETRY_PROPOSAL.md#implementación-autorizada-2026-11-12-cierre2026-11-13).

# Cierre de recuperación y seguimiento —2026-11-12

## Cambios realizados

Se reutilizan la bandeja existente171/172, vistas por estado, filtros por sucursal,
cuenta/préstamo/cliente/vencimiento, causas clasificadas, intentos con fecha e importe
cuando se registró, observaciones append-only, permisos y cobro canónico. No se
crea otra cola, otro cobro ni otro sistema de autorizaciones.

Correcciones puntuales frontend en autodebit-exceptions.component.ts/html/scss:
- Invalidación de contadores al consultar y ante error: no mostrar cantidades de
  una consulta anterior como si fueran actuales.
- Detalle con carga/error independientes y generación de consulta; respuestas
  tardías tras cerrar/cambiar ejecución no reabren ni sustituyen la selección.
- Guardado de observaciones bloquea cerrar/cambiar ejecución/editar texto. Se
  conserva la clave idempotente al reintentar tras un error y el historial existente.
- Acción explícita para refrescar estado y revisar cuenta/autorizaciones vigentes.
- Recuperación hacia Pagos solo si el frontend tiene payments.view y payments.create,
  además de canCollect del servidor; en otro caso se dirige a revisar la cuenta.
  Esto no concede permiso ni crea operación: el destino vuelve a validar sus controles.
- Importe cobrado diferenciado del importe de cada intento; ausencia de importe no
  se presenta como cero. Fecha de actualización etiquetada como tal, sin fingir que
  sea la fecha de fallo (cada intento conserva su fecha real).
- Texto explícito: un cobro manual NO reejecuta el débito, ni reinicia sus contadores.
  Transferencias, Caja u otros medios conservan sus validaciones propias; no se
  afirma que todo pago manual exige el mandato de débito automático.

## Límite financiero: reintento manual y asignaciones

NO existe endpoint aprobado que reabra una ejecución FAILED, adelante RETRY_PENDING,
reinicie contadores o cambie su cuenta/obligación. La autorización de esta tarea
exige documentar cambios protegidos antes de implementarlos: **esa parte queda
pendiente de autorización específica**, no sustituida por un botón que cobre por
fuera del motor171. No se retocan workers, SQL, cálculos, límites, saldos o asientos.

Para definir ese reintento se requieren decisiones sobre estados admisibles,
consumo de intentos, máximo/ventana/vencimiento y autoridad. Cualquier contrato
posterior debe revalidar cuota aún pendiente, mandato activo, elegibilidad/cuenta,
producto/tenant, alcance, SoD, ejecución previa e idempotencia bajo los locks
canónicos. No implementar un reset de FAILED como atajo. No se diseñó ni aplicó
migración nueva. La reactivación/revocación/reemplazo de mandatos ya disponible en
la cuenta conserva su aprobación independiente y no reabre una ejecución agotada.
La asignación de una ejecución fallida a otra persona no tiene capacidad aprobada
existente: no se inventa. Se mantienen observaciones y alertas con auditoría.

## Pruebas ejecutadas

Evidencia en artifacts/autodebit-recovery/ (ignorada por Git).
- RED:3FAIL/9PASS en la suite de interfaz: contadores obsoletos, respuesta tardía
  y cierre/cambio durante guardado. Casos conservados después de corregir.
- GREEN focal inicial:27/27 cuentas/débitos/alertas/excepciones.
- Final: npm run verify PASS; frontend ChromeHeadless completo1801/1801PASS,
  sin build de producción. Pruebas de navegación por permisos e idempotencia de
  observaciones incluidas; suites existentes no debilitadas.
- PostgreSQL:45/45PASS,0SKIP, tres suites existentes de débitos/alertas/excepciones.
  Incluye dos workers, caída/reinicio, pagos/retiros/transferencias/revocación
  concurrentes, cuotas pagadas, mandatos vencidos/inactivos, restricciones,
  fondos/reintentos limitados, RLS, permisos, auditoría y conciliación canónica.

La primera invocación usó por error security-sweep-local con fixtures que importan
la autorización regulatoria como dueño:3FAIL REGULATORY_IMPORT_FORBIDDEN,0PASS.
No se alteró esa protección. La ejecución correcta usa una copia TEMPORAL del
arnés oficial postgres-complete con selección de las tres suites; dueño no superuser,
FORCE RLS y rol runtime auxiliar oficiales. Solo initdb loopback desechable; no lee
.env. Fuente reproducible del arnés focal en artifacts/autodebit-recovery/.
No se presenta el primer intento fallido como prueba aprobada ni se amplían ACL.

No ejecutado: WebKit/Firefox, nuevo E2E de navegador/API, suites financieras globales
sin relación, builds productivos, empaquetado, deploy o bases persistentes. No se
modificó backend/API ni versión1.5.3/schema190/migraciones/baselines/Admin. Se
preservan cambios previos de versiones de productos y documentación de release.

Los cambios de seguimiento son funcionales y probados localmente; el reintento
manual y las asignaciones nuevas siguen sin implementarse por el límite anterior.
El cobro canónico puede resolver obligaciones por medios legítimos sin que un
mandato revocado autorice un débito desde la cuenta. Ningún enlace prueba que la
cuota siga pendiente: servidor y transacción vuelven a decidir al confirmar.

---

# Gestión de excepciones de débitos automáticos — 2026-11-03

Estado: **GO técnico local de la bandeja y el seguimiento; NO-GO productivo.**
Sin migración: se construye sobre las tablas 171 (ejecuciones e intentos) y 172
(alertas), la auditoría append-only (147) y el cobro canónico de Pagos (170).
Principal185/Admin004 intactos; producto sin cambio de versión. Sin bases
persistentes, producción, Billing/AlgoBack, AlgoCrédito Admin, commit ni deploy.

## 1. Diagnóstico

- El worker 171 ya registra cada intento (resultado, importe, disponible, detalle)
  y deja la ejecución en SCHEDULED, RETRY_PENDING, SUCCEEDED, NOTHING_DUE, FAILED,
  CANCELLED o REVERSED. La corrección 25P02 (SAVEPOINT `autodebit_locks_171`)
  hace que 55P03 y 40P01 terminen como `TECHNICAL_ERROR`, consuman un intento y
  se reprogramen; el detalle guardado es la primera palabra del mensaje de
  PostgreSQL (`canceling`, `could`, `deadlock`).
- La bandeja 172 cubre lo que requiere una persona (fallo definitivo, reintentos
  agotados, fallo técnico repetido, atraso), con reconocer (= tomar el caso),
  atender con nota, historia y auditoría.
- Faltaba: ver todos los débitos (no solo los alertados), filtrar por sucursal,
  préstamo, cliente y período, explicar el motivo sin términos técnicos,
  distinguir falla técnica/operativa/del cliente, mostrar el estado real de la
  cuota, decir la acción permitida y registrar observaciones de seguimiento.
- **Recuperación segura existente:** el cobro canónico de Pagos (desde la cuenta
  del titular o en caja). Revalida mandato, fondos, préstamo, huella de intención
  e idempotencia. No se crea otra vía de cobro ni de reintento.
- **Mecanismo inexistente:** reintento manual de una ejecución, asignación a otra
  persona y cola de solicitudes de recuperación. Requieren estado persistido
  (migración) y, el reintento, tocar el motor protegido. **No se implementan**:
  la bandeja hace seguimiento y lleva al cobro canónico.

## 2. Funcionalidad y ubicación

Cuentas de clientes → pestaña **Alertas** → selector **Alertas | Todos los débitos**.

- **Todos los débitos** (`autodebit-exceptions.component`): vistas Requieren
  atención, Fallidos, Reprogramados, Pendientes, Completados y Todos, con
  contadores; filtros de sucursal (si hay más de una autorizada), búsqueda por
  préstamo/cuenta/cliente y período de vencimiento. Cada fila: situación,
  préstamo y cuenta, vencimiento y estado de la cuota, intentos `n de m` y próximo
  intento, motivo y clase.
- **Detalle**: acción permitida, motivo explicado («No se movió dinero» en las
  fallas técnicas), datos, recibo si lo hubo, historial de intentos explicado,
  alertas relacionadas, observaciones y el formulario para añadir una.
  Cuando la ejecución falló sin más intentos y la cuota sigue pendiente, y quien
  consulta puede cobrar, ofrece **«Cobrar la cuota en Pagos»**
  (`/pagos?loanId=…&accion=nuevo`).
- **Desde una alerta**: «Seguimiento del débito» abre ese débito en la bandeja.
- Estados de carga, vacío y error HTTP distintos; responsive.

API (sin migración):

| Ruta | Permiso | Efecto |
|---|---|---|
| `GET /accounts/autodebit/exceptions` | `accounts.view` | Lista, filtros y contadores |
| `GET /accounts/autodebit/exceptions/:executionId` | `accounts.view` | Detalle |
| `POST /accounts/autodebit/exceptions/:executionId/notes` | `accounts.autodebit.manage` (ruta y servicio) | Observación en auditoría |

Clasificación (`account-autodebit-exceptions.rules.ts`):

| Clase | Resultados |
|---|---|
| Motivo del cliente | Fondos insuficientes, supera el límite, atrasos fuera del mandato |
| Falla operativa | Mandato inactivo/vencido, cuenta restringida, préstamo no cobrable, módulo no disponible, autorización no vigente, producto sin débitos, configuración contable |
| Falla técnica | 40P01 → «Conflicto entre procesos simultáneos»; 55P03/NOWAIT → «Préstamo o cuenta ocupados»; otro → «Falla técnica del servicio» |

Acción permitida: esperar (programado o reprogramado; advierte si la causa no se
corrige sola), cobrar en Pagos (falló y la cuota sigue pendiente), confirmar el
resultado (la cuota ya se cobró por otro medio, o terminó con alerta abierta),
revisar (cancelado o revertido). Requiere atención: falló con la cuota pendiente,
o tiene una alerta abierta.

**Confirmar el resultado** reutiliza «Marcar atendida» de la alerta 172; su
auditoría ahora incluye el estado de la cuota (`obligationState`).

## 3. Permisos y seguridad

- Consultar: `accounts.view`; empresa por RLS; sucursal por la RLS restrictiva de
  cuentas y préstamos más el filtro explícito (`assertAuthorizedBranch`); cartera
  asignada (`l.assigned_to`). Fuera de alcance responde 404.
- Nombre del titular y búsqueda por nombre solo con `clients.view`.
- Observar: `accounts.autodebit.manage` en la ruta y en el servicio, declaración
  vigente y ninguna relación con el titular (`assertDecisionAllowed`), **sin
  excepción OWNER**.
- Observaciones: evento append-only `ACCOUNT_AUTODEBIT_EXCEPTION_NOTED` en
  `audit_logs` (runtime sin UPDATE/DELETE; la purga conserva `ACCOUNT_%`).
  Idempotentes por clave (cerrojo transaccional por empresa y clave): misma clave
  y contenido devuelve la misma; otro contenido, 409 `IDEMPOTENCY_CONFLICT`.
- Nunca se expone el detalle técnico ni el SQLSTATE; el detalle de intentos
  técnicos se devuelve vacío y se explica.
- Ninguna ruta cobra, reintenta, cambia ejecuciones, alertas o mandatos, ni marca
  SUCCEEDED. Obligaciones, política y máximo de reintentos, idempotencia, saldos,
  REC/MOV, conciliación, historial de intentos y estados canónicos intactos.

## 4. Pruebas (solo PostgreSQL desechable)

- `backend/test/account-autodebit-exceptions.test.ts` (3): clasificación sin
  términos SQL, situación/acción/atención y validación estricta.
- `backend/test/postgres-customer-accounts-autodebit-exceptions.test.ts` (8+raíz),
  worker real 171 y barrido 172, fixtures de la suite 172:
  1. vistas vacías, período inválido, ids inválidos/ajenos;
  2. reintentos agotados por fondos: atención, clase, cobro en Pagos, sin pagos;
  3. 55P03 y 40P01 por el camino real de registro del motor (falla inducida con el
     SQLSTATE y el mensaje de PostgreSQL, solo en la base desechable): reprogramado como falla técnica, sin
     códigos ni mensajes en la respuesta, sin dinero; un solo cobro al recuperarse;
  4. reintentos técnicos agotados → cobro canónico por transferencia: la ejecución
     sigue FAILED, la cuota PAID, confirmar el resultado registra `PAID`, el worker
     no vuelve a cobrar (un solo pago);
  5. observaciones: replay, conflicto (contenido y actor), 5 solicitudes
     simultáneas con la misma clave, observaciones con el worker y el barrido a la
     vez, huella monetaria idéntica;
  6. sin permiso de gestión (403), conflicto de interés, cartera, filtros de
     préstamo/período/sucursal, otra sucursal (RLS), otra empresa;
  7. caída antes del COMMIT de una observación: nada registrado; el reintento la
     registra una vez y repetirla no duplica;
  8. rol runtime real no dueño: no reescribe ni borra observaciones ni marca
     SUCCEEDED; sin contexto no ve ejecuciones.
- RED: sin el ocultamiento del detalle técnico la prueba 03 falla. Sin el cerrojo
  de idempotencia la prueba 05 **no** falló: la carrera no se reprodujo de forma
  determinista (límite declarado).
- Inventario de rutas (`customer-accounts.test.ts`): 140 rutas, las tres nuevas
  con sus permisos, ninguna cobra.
- Frontend: `account-autodebit-exceptions.spec.ts` (9) y ampliación de
  `account-autodebit-alerts.spec.ts` (seguimiento, error sin vacío).
- E2E (`accounts-integration`): alerta real del worker → seguimiento → motivo,
  enlace a Pagos, observación, bandeja sin desbordamiento; ninguna petición de cobro.

Resultados y comandos en [TESTING](../../../docs/TESTING.md#excepciones-de-débitos-automáticos--2026-11-03).

## 5. Limitaciones y riesgos

- Sin reintento manual ni asignación explícita a otra persona: «Reconocer» de la
  alerta registra quién toma el caso. Implementarlos exige una migración nueva y,
  el reintento, autorización específica del Financial Core.
- El cobro manual depende de que el operador use Pagos; la bandeja no lo impone.
- La caída de 55P03/40P01 se probó con fallas inducidas con el SQLSTATE real en el
  camino de registro del motor; las esperas de cerrojo y deadlocks naturales ya
  están certificados en la investigación 25P02.
- **Hallazgo corregido (2026-11-03, autorizado por el propietario):** las consultas
  171 `GET /accounts/autodebit/executions`, `GET /accounts/autodebit/mandates`, el
  detalle del mandato (y sus ejecuciones) y las respuestas de alta/transición de
  mandatos devolvían el nombre del titular sin `clients.view`. Ahora lo omiten
  (`holderFirstName`/`holderLastName` nulos), como alertas y excepciones; resto del
  contrato, permisos y cálculos sin cambios. RED en la prueba 06 con el servicio
  anterior (7 PASS/2 FAIL), GREEN 9/9. La interfaz muestra el número sin «·» colgado.
- La interfaz de alertas deja de mostrar el «Último detalle» técnico en bruto.
