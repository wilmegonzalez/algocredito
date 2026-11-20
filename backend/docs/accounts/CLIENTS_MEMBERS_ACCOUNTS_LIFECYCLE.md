# Clientes, socios, cumplimiento y apertura de cuentas

## Autorrevisión KYC — 2026-11-19

El catálogo v1 devuelve `NO_APPROVED_PROCEDURE` en la bandeja y al preparador de
la última versión pendiente. `administration` identifica los dos bloqueos
vigentes: `NO_FORMAL_PROCEDURE` y `NO_DESIGNATED_AUTHORITY`. Aprobar y devolver
requieren otra persona. El servicio conserva `CLIENT_COMPLIANCE_SELF_REVIEW` y
PostgreSQL rechaza que el preparador figure como revisor. No hay comandos
administrativos de escritura para esta excepción. El riesgo KYC y la lista
informativa de revisores no autorizan.

### Flujo administrativo diseñado, pendiente de autorización

| Transición | Control requerido |
| --- | --- |
| Solicitar | El actor autorizado de la empresa identifica el procedimiento permitido y la versión de la política. Se registra la solicitud con justificación y empresa resuelta por sesión. La solicitud por sí sola carece de efecto. |
| Aprobar | Una autoridad expresamente designada e independiente del Owner y del solicitante verifica la evidencia privada de aprobación formal. La autorización queda ligada a empresa, procedimiento, versión, fundamento, aprobador, fecha, vigencia, referencia y huella de la evidencia. |
| Activar | Una operación administrativa autorizada revalida la aprobación, la versión y la evidencia, sin posibilidad de ampliar su alcance o vigencia. Un registro aprobado sin activar sigue bloqueado. |
| Suspender | Una decisión autorizada detiene usos ulteriores y agrega un evento de suspensión con actor, fecha y motivo. Volver a habilitar requiere revalidación formal. |
| Revocar | Una decisión autorizada agrega un evento terminal y bloquea usos ulteriores desde su confirmación. Se conserva el historial de autorizaciones y decisiones anteriores. |
| Vencer | La vigencia se valida en cada decisión contra el reloj de PostgreSQL, incluso si no se ha ejecutado una tarea de mantenimiento. |

La autorización se verificaría dentro de la transacción de la decisión. Para
evitar carreras, la revisión y los cambios de autorización deben compartir la
misma exclusión por empresa y procedimiento. También deben coordinarse los
cambios que alteren la elegibilidad. Las guardas deben verificar al Owner
efectivo, ausencia de otro revisor elegible, vigencia y estado bajo el mismo
control. La decisión y su auditoría deben guardar justificación, fundamento y
versión. Ninguna decisión ya registrada se reescribe al suspender o revocar.
Los procedimientos no clasificados, AML, desembolsos, operaciones financieras
sensibles y revisión independiente obligatoria quedan fuera.

AlgoCrédito Admin es candidato a administrar el expediente y verificar
evidencia, con su flujo de solicitudes, MFA, reautenticación y auditoría.
Las autorizaciones firmadas actuales se limitan a `DEPOSIT_TAKING` y
`CUSTOMER_BALANCE`. Sus firmantes y roles administrativos no son evidencia de
una designación KYC. Antes de implementar escrituras se necesita el acto formal
que identifica los procedimientos admisibles, quién puede aprobar, activar,
suspender y revocar, y qué evidencia permite verificar esa designación y su
vigencia. No se añadió un puente de escritura ni se cambió el schema.

### Validación local

`postgres-kyc-self-review.test.ts` 5/5 con PostgreSQL desechable y
el rol real de ejecución. Cubre Owner único autorizado y con un revisor elegible,
empleado, empresas distintas, intentos concurrentes, rechazo de autorizaciones
enviadas por el usuario, rechazo SQL y auditoría de una revisión independiente.
`frontend verify`, tipos backend y 72/72 unitarias focalizadas completados.
E2E con base desechable y compilación de desarrollo: Chromium 9/9 y WebKit 3/3,
incluida la lectura del estado por HTTP y la revisión por otra persona.
La activación, la revocación y la expiración de autorizaciones reales quedan
pendientes del flujo habilitable y no se pueden certificar con el catálogo v1.

## Corte vigente —2026-11-02

**IMPLEMENTADO y probado en entornos desechables.** La numeración de socios y la
bandeja de cumplimiento amplían el flujo anterior, sin sustituir cliente, socio,
titular, evaluaciones versionadas ni el motor de apertura. Producto1.4.9 intacto.
Fuente principal185 preparada y certificada; Admin004 permanece inmutable. No se
aplicó185 a la base persistente ni se modificaron sus usuarios, roles, .env o datos.
No producción, commit, push, tag ni deploy. Las secciones del01/11 de abajo son
el corte anterior, no la descripción de la numeración nueva.

### Serie de socios

- Administración → Numeraciones y secuencias → Socios. Usa el mismo catálogo,
  revisión optimista, vista previa, barreras, reservas y auditoría canónicos.
- Serie `MEMBERS` independiente de `ACCOUNT_SAVINGS`; predeterminado
  `SOC-{SEQ:6}`, sin reinicio. Admite prefijo, año/mes/día y relleno1–18. Ejemplo:
  `SOC-{YYYY}-{BRANCH}-{SEQ:6}`. `{BRANCH}` solo se admite en Socios; usa el código
  registrado de la sucursal del cliente, resuelto en servidor, no el usuario.
- Hay un contador institucional por período, nunca por sucursal ni registrador.
  Reinicio solo cuando la administración lo elige; reiniciar requiere año en el
  formato (mes además en reinicio mensual, capacidad ya existente). El año/fecha
  de numeración es el día actual de la empresa, no una fecha histórica de ingreso.
- Máximo60 caracteres, incluyendo hasta40 del código de sucursal. La vista previa
  usa una sucursal activa; no reserva. El registro confirma la sucursal del cliente.
- Solo `organization.manage` configura el contador o introduce una referencia
  histórica manual por API. El formulario operativo asigna número automáticamente.
  `accounts.manage` registra explícitamente al socio; jamás lo hace crear cliente.
- Los números anteriores, duplicados y ausentes heredados se conservan sin retoque.
  Nuevas referencias no pueden reutilizar las de afiliaciones activas ni finalizadas.
  Un nuevo registro genera un número nuevo; no renumera ni reactiva el anterior.
- Clave opcional de idempotencia para compatibilidad de API; la UI la envía y la
  conserva al reintentar. Huella incluye cliente, fecha, referencia y actor. Una
  respuesta perdida se recupera sin otra afiliación, reserva ni auditoría. Repetir
  una clave antigua después de una baja devuelve la baja, sin reactivarla.
-185 añade exclusivamente el módulo al catálogo cerrado y columnas de recibo/
  sucursal en `party_affiliations`, índice único de clave y guarda de historia/
  referencias. No crea otro motor de secuencias ni toca dinero, libros o documentos.

### Cumplimiento y recorrido

1. Un solo expediente de cliente sirve para préstamos, ahorro o ambos. Afiliarlo
   requiere una acción explícita y una admisión institucional previa; no se agrega
   otra aprobación de membresía ficticia. Estados existentes `ACTIVE`/`ENDED`.
2. Apertura comprueba afiliación, identidad, cumplimiento y demás requisitos antes
   del POST. Se subsana dentro del mismo componente, conservando cliente, producto,
   observación y clave; documentos usan el expediente y retorno autorizado.
3. El perfil nuevo no preselecciona riesgo bajo, condición PEP, origen de fondos,
   banda transaccional ni nivel de diligencia. Reutiliza ocupación y una versión
   previa cuando existe. Países se eligen por nombre en español; el API almacena
   los mismos códigos. No se infiere nacionalidad a partir del emisor del pasaporte.
4. La UI exige una evaluación escrita (≥10 caracteres) que explique riesgo,
   verificaciones PEP y evidencia examinada. Reutiliza `notes`, sin nuevos campos
   persistentes ni cambio de su contrato opcional para consumidores anteriores.
   El backend ya exige riesgo/PEP/origen/banda/nivel explícitos y aprobación ajena;
   no asigna puntuaciones ni acredita automáticamente verificaciones externas.
   PEP/relacionado y riesgo alto siguen exigiendo diligencia reforzada.
5. Se puede vincular un documento ya registrado, ver metadatos/vencimiento y abrir
   el expediente con sus permisos. No se carga el mismo archivo de nuevo. Cambios
   de evidencia se tramitan preparando una nueva evaluación; no se reescribe la
   anterior. Se muestran evaluación, observación del revisor e historial.
6. Clientes y cuentas → Revisión de cumplimiento (`/clientes/cumplimiento`): cola
   paginada20, máximo50 por API, búsqueda por nombre≤80 caracteres y últimas
   versiones realmente pendientes. El GET usa RLS y clientes de la sucursal
   autorizada; no es otra solicitud ni otro sistema de aprobación.
7. OWNER ve evaluaciones ajenas cuando tiene el permiso. El expediente indica quién
   preparó y hasta50 revisores activos con permiso/acceso a la sucursal, sin
   relación incompatible, y si deben actualizar su declaración de conflictos.
   No hay asignación artificial de revisor. Sin otro revisor, explica asignar el
   permiso y sucursal a una persona distinta mediante Usuarios y permisos.
8. La revisión reutiliza el comando existente: preparador distinto, declaración
   de conflictos vigente, ausencia de conflicto, última versión y una sola decisión.
   OWNER no recibe facultades de plataforma ni puede revisar su propia preparación.
   La UI distingue falta de permiso, preparación propia y declaración pendiente;
   respuestas antiguas no sustituyen el expediente del cliente recién seleccionado.
9. Tras revisar, desaparece de la cola, se actualiza el perfil y se vuelve a
   comprobar la apertura. Otra persona autorizada aprueba la cuenta; solo entonces
   se asigna su número `ACCOUNT_SAVINGS`. Nunca se activa ni mueve dinero por visitar
   la cola, guardar el perfil o registrar al socio.

No se incorporan proveedor de listas AML/PEP, riesgo automático, membresía PENDING,
expiración automática de membresía, ni obligaciones jurídicas nuevas. Se conserva
la política de suspensión/eligibilidad y la temporalidad de revisión KYC existentes.
La lista de países es una utilidad local; no hay dependencia visual nueva.

### Evidencia actual

- PostgreSQL completo: **1451 PASS/0 FAIL/0 SKIP**, P0 y Financial E2E incluidos.
  Cuentas focal:24/24 después de reforzar concurrencia entre clientes/actores.
- Backend público: **1145 PASS/0 FAIL/225 PG SKIP** en el runner sin DB; raíces PG
  ejecutadas por separado arriba. Build PASS. Frontend `verify:full`: **1571 PASS**,
  tipos, arquitectura, contratos y build producción PASS. Avisos anteriores de
  my-integrity y presupuesto SCSS de Suscripciones siguen sin cambios.
- Navegador real/API/roles/PG: Chromium6/6 escritorio/tablet/móvil, WebKit2/2 móvil;
  recorrido socio automático → identidad → evaluación → cola OWNER → otra sesión
  revisa documentos y aprueba → OWNER solicita → otro usuario activa → número AHO,
  saldo0.00DOP. Se incluyen claro/oscuro, comprobación de overflow y capturas.
- Admin/Linux con principal185:64/64; contrato de arranque184/185:1/1; par de
  manifiestos:7/7, incluido rechazo de175 y186. Build Admin y sintaxis Bash PASS.
- Baseline185 desde historia canónica/restauración, instalación vacía oficial,
 184→185 y185→185 vía migrador, negativos de huella/ruta/downgrade y matriz de
  equivalencia/rollback SQL PASS. Literal SQL185 repetido y backup/restore con
 282 tablas y todas sus filas/columnas anteriores idénticas, incluso duplicados
  históricos de socio.392 componentes anteriores conservan sus bytes de entrada.
  SQL/preflight/verify≤184 y Admin001–004 no se editaron.185 también queda inmutable.
- Compatibilidad de rutas antiguas compuesta con la certificación184 archivada
  y el paso184→185 demostrado; no se presenta como otra ejecución directa de todos
  los prefijos históricos. Ver evidencia versionada en deployment/reports/*v185*.

Evidencia ignorada por Git: `artifacts/member-compliance` (logs, capturas, inventario
histórico, rutas y resumen). Prueba reproducible de conservación/restauración:
`bash deployment/tests/upgrade-184-185-member-numbering.test.sh`. Recorrido visual:
`bash deployment/tests/accounts-opening-ui-local.test.sh`, o
`UI_E2E_BROWSER=webkit bash deployment/tests/accounts-opening-ui-local.test.sh`.

### Fallos observados, correcciones y límites de GO

- La primera pasada detectó el nombre equivocado `clients.branch_id`: se corrigió
  a sucursal de servicio/origen real, sin agregar otra columna de cliente.
- Se corrigió navegación documental: antes `seccion=documents` solo se atendía con
  un borrador de apertura. La revisión sin ese borrador caía en General. Ahora
  atiende la sección permitida y conserva retorno a la bandeja.
- Fixtures iniciales: revisor sin permiso KYC/documentos (se asignó explícitamente
  en ese harness, no en producción); expectativa textual incorrecta; formularios
  Angular aún sin estabilizar; múltiples sucursales en el seed de conservación.
  Se corrigieron los datos/esperas, sin sustituir decisiones reales ni aserciones.
- Chromium tablet inicialmente llegó al límite API compartido por IP. Ambas
  pruebas respetan ahora los headers de presupuesto y esperan su reinicio; no se
  aumentó el límite ni se relajaron las aserciones.
- Las comprobaciones estáticas de migración no reconocían un bloque DDL protegido
  seguido de funciones/triggers repetibles. Ahora verifican su recibo/versión y
  siguen comprobando la cola no protegida; nuevos negativos y replay SQL real.
  No se retocó185 para acomodar el test después de certificar su baseline.
- La prueba de vencimiento180 creaba la declaración en una fecha civil posterior
  y luego cambiaba a UTC−12, dejándola aún no vigente. Usa ahora una empresa
  sintética independiente y crea la declaración en UTC−12 antes de avanzar a UTC+14.
  Conserva todas las aserciones de vencimiento; la regla de negocio no cambió.
- Reapareció una vez el incidente **previo**25P02 del test concurrente de worker171
  (reinicio de tres workers). La batería final1451/1451 pasa; el worker y sus tests
  no se editaron. No se inventa la causa ni se declara corregido. El corte previo
  ya lo documentaba; debe seguirse con autorización concreta si se investiga su
  motor. El log final del clúster queda conservado, sin datos persistentes.
- Intentar la suite documental Admin nativa en Mac falló porque su fixture exige
  Linux/root. Se detuvo ese proceso desechable y se ejecutó el harness oficial
  Linux64/64, sin omitir ni reemplazar las pruebas.

**GO técnico local del módulo probado**, con la observación concurrente anterior
abierta; no es una nueva certificación global de ausencia de defectos del worker
ni GO de release/producción. No se generaron paquetes ni se aplicó185 en la base
persistente. Para usar estas funciones fuera del harness se requiere una futura
actualización autorizada: Admin compatible184–185 primero si se parte de184/004,
principal185 después y backend/frontend públicos de esta revisión. Admin004 no
recibe otra migración. Los binarios anteriores de Admin que exigen184 exacto no
son compatibles con185 y no deben utilizarse con esa base.

---

## Corte anterior —2026-11-01

## Resultado y alcance

**GO técnico local del flujo implementado**, sobre contratos existentes. No es un
GO productivo ni una declaración de corrección del incidente concurrente indicado
abajo. Producto1.4.9; principal184/Admin004 sin cambios. Sin migraciones, datos
persistentes, Billing/AlgoBack, versión, commit, push, tag ni deploy.

El alta de cliente conserva un expediente para préstamos, cuentas o ambos; no crea
una afiliación ni una cuenta. Socio es un registro de afiliación institucional del
mismo cliente. Titular es el vínculo del cliente con una cuenta efectivamente
solicitada/activada. No se duplica el cliente para cambiar su actividad.

## Problemas comprobados y cambios

- La ficha del cliente enviaba la apertura sin consultar `opening-context`; el
  rechazo por socio aparecía al enviar. Ahora consulta el contexto canónico al
  cargar, elegir producto y guardar cambios de afiliación/cumplimiento. Bloquea el
  envío mientras consulta, si falla o si el requisito/cupo no se cumple. No presenta
  errores de infraestructura como falta de socio y descarta respuestas antiguas.
- La apertura general ya consultaba requisitos, pero enviaba al expediente en otra
  pestaña sin continuación. Ahora reutiliza el panel existente en modo afiliación
  o cumplimiento dentro del diálogo, sin otro formulario de cliente ni otro motor.
  Las formas de subsanación quedan fuera del formulario de solicitud para evitar
  que un guardado interno envíe accidentalmente una apertura.
- Para identidad u otros datos del expediente usa el router en la misma pestaña.
  Conserva solo cliente/producto/motivo/clave idempotente en el estado de navegación;
  valida su forma, descarta supuesta autoridad extra y reconsulta al regresar.
  No se envía tenant ni se considera ese estado una autorización.
- El contexto agrega `clientName` de la misma consulta RLS para identificar al
  titular también al volver. No cambia la elegibilidad ni reserva cupo/número.
- Mensajes distinguen permisos de afiliación, documentos y cumplimiento. El alta de
  socio es una acción explícita para una afiliación admitida por la institución;
  guardar o visitar una pantalla nunca equivale a abrir/aprobar una cuenta.
- La subsanación mantiene cliente, producto deseado, motivo y clave. Formularios
  compartidos usan el control de cambios sin guardar y al guardar se limpian como
  corresponde. Un resultado desactualizado no sustituye una comprobación nueva.
- WebKit móvil exponía el ancho intrínseco del input de archivo invisible al
  actualizar documentación. El control quedó acotado, con foco visible en su
  etiqueta; metadatos y aviso de retorno ajustan su contenido sin desbordamiento.

## Recorrido vigente

1. Buscar o registrar al cliente. Reutilizar su documento/país/tenant y expediente;
   las protecciones existentes contra duplicados permanecen en backend/PostgreSQL.
2. Seleccionar cliente y producto. El backend comprueba su aprobación/estado,
   membresía cuando corresponda, documento vigente, diligencia requerida y cupo.
3. Completar solo lo que indique: socio en el panel compartido, cumplimiento con
   sus permisos y revisión independiente, o documentación en el expediente.
4. Regresar y comprobar. No se crea ninguna solicitud al subsanar ni se autoafilia.
5. Solicitar apertura. El comando revalida dentro de su transacción y conserva la
   idempotencia. La cuenta pendiente no tiene número ni saldo depositado.
6. Otra persona autorizada decide cuando corresponde, con declaración de conflictos
   y guardas existentes. La activación asigna el número canónico; depósito aparte.
7. Suspensión, restricciones y cierre conservan capacidades, revisión, estados,
   saldos e historia actuales. No se cambiaron estas transiciones para la UX.

## Membresía y límites del modelo

El contrato existente solo admite `ACTIVE` y `ENDED`. Ausencia de afiliación
(antes de registrarla) y afiliación finalizada impiden una apertura que exige socio.
La prueba negativa confirma que no se puede insertar `PENDING` fingiendo un estado
admitido. No existe un expediente nativo de solicitudes de membresía ni un estado
`EXPIRED`/vencimiento programado: no se simuló ni se convirtió la preparación de
cumplimiento en una aprobación de socio. La vigencia conserva la semántica existente
por estado; no se incorporaron nuevas reglas temporales o de admisión institucional.
Si se pretende un circuito de admisión pendiente o caducidad automática, requiere
un contrato funcional propio y el siguiente upgrade, no editar160/174/184.

## Numeración y controles conservados

El asignador sigue siendo `withCommercialNumber`; ahorro usa la serie canónica de
la empresa `ACCOUNT_SAVINGS`. No se añaden secuencias por producto, sucursal o actor,
no se fusionan módulos históricos ni se renumeran cuentas. La nueva prueba usa dos
productos, dos sucursales y diferentes solicitantes; las emisiones concurrentes
pertenecen a la misma serie, con números únicos. La suite anterior de20 activaciones,
rollback, idempotencia, números sellados, otras familias y RLS queda intacta.
No se promete ausencia universal de saltos en PostgreSQL.

## Pruebas y evidencia

- PostgreSQL completo: **1449 PASS /0 FAIL /0 SKIP**, incluidos P0 y Financial E2E.
- Focal de cuentas: **22/22**. Nuevos casos de ciclo/duplicados y serie compartida;
  requisitos y variantes de prueba aislados por tenant para no consumir números de
  fixtures anteriores. Aserciones existentes conservadas.
- Backend: **1143 PASS /0 FAIL /225 PG SKIP** en unitarias; raíces PG ejecutadas
  en la batería completa. Build PASS.
- Frontend: **verify:full1568/1568**, tipos, arquitectura y build PASS. Nuevas
  regresiones de preflight, fallos técnicos, concurrencia de respuestas, subsanación
  sin envío, permisos y retorno de navegación sin autoridad.
- Chromium:6/6 (escritorio/tablet/móvil). WebKit:2/2 móvil. App/API/roles/PostgreSQL
  reales y datos/documentos sintéticos; sin mocks de elegibilidad/aprobaciones.
  Socio → documento versionado → retorno → solicitud → aprobación independiente,
  cuenta activa con saldo0.00. Capturas claras/oscuras y comprobación de overflow.
- Registro sin afiliación, duplicados de documento por tenant/país, KYC pendiente
  y vencido, retiro/baja de afiliación, RLS, permisos, auditoría, suspensión/cierre,
  préstamo más cuenta y operaciones financieras conservadas se ejercitan en las
  suites canónicas. No se inventaron estados de afiliación para marcar casos PASS.

Comandos oficiales ejecutados:

```bash
bash deployment/tests/postgres-complete.test.sh
(cd backend && npm run test:build && npm run build)
(cd frontend && npm run verify:full)
bash deployment/tests/accounts-opening-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-opening-ui-local.test.sh
```

Evidencia local fuera de entregables: `artifacts/client-lifecycle/`. El runner
completo se repitió también con una copia temporal del mismo harness que conserva
su log PostgreSQL al finalizar, sin cambiar tests ni conexiones persistentes.

## Incidencias y riesgo residual

El primer ensayo completo falló en el caso existente de dos workers/reinicio de
171: SQLSTATE25P02 al registrar un intento tras abortarse una transacción. No se
modificó el motor ni se declara corregida su causa; no se reprodujo en las tres
baterías completas posteriores (dos de ellas íntegramente PASS). No se atribuye a
carga, entorno o prueba sin evidencia. Requiere investigación específica si se
reproduce; la autorización de UX no permite alterar ese Financial Core por rutina.
El GO de este cambio no certifica la ausencia de esa intermitencia financiera.

Otros fallos fueron de nuevas semillas (columna de sucursal incorrecta, falta de
una declaración y consumo del primer número de una fixture compartida), de la espera
E2E que buscaba POST en una carga PUT y el overflow real descrito arriba. Se corrigieron
sin modificar SQL histórico, relajar aserciones, elevar límites ni convertir fallos
en skips. Los ensayos iniciales fallidos se conservan separados de la evidencia PASS.
