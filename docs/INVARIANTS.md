# Invariantes — no romper

## Refuerzo de cierre de Caja (2026-12-13, pendiente de recertificación)

El cierre guiado no sustituye el doble recuento ni modifica las partidas
contables. No se declara/cierra custodia con jornadas, entregas o traspasos
vivos en su alcance. No se reabre jornada con entrega pendiente o devolución
confirmada; se cancela solo el pendiente con autorización y auditoría. No se
fabrican fondos para resolver custodias terminales. Con 237 la elegibilidad
operativa y la autorización efectiva son independientes: no se inicia
fondo con una función incompatible, ni se abandona una asignación física
mediante un cambio de función en Equipo. Guardas de servicio según
[ADR-016](../backend/docs/cash/adr/ADR-016-cierre-guiado-y-recepcion-de-efectivo.md).

La recuperación de una custodia terminal exige el traspaso de los billetes
pendientes, aprobación independiente, recepción exacta y contabilización
en un período abierto. El cierre se registra en la fecha vigente y conserva
la jornada original, su custodia y sus hechos históricos.


## Membresías de roles · esquema 237

Los permisos efectivos se resuelven con la relación tenant–membresía–rol.
Horario y cartera asignada conservan sus restricciones individuales aunque
se cambien los roles. La función operativa aporta designación y elegibilidad.
La propiedad conserva su trámite exclusivo y se verifica por el vínculo
vigente. Los expedientes conservan la autoridad existente cuando se decidió.


## Candidato 230 · Cierre de metas y mapeos

El mapeo aprobado se resuelve por fecha de cada columna. Solo cambia la
presentación. El mayor conserva importes y asientos. Una propuesta incluye
cada cuenta que admite asientos una sola vez, con clase compatible. La
revisión es independiente y la historia de propuestas y aprobaciones se
conserva. Las metas se acotan al tenant, la sucursal y la moneda pertinente.

## Titularidad, cobertura y atribución de recuperaciones

Cada cuenta aporta una sola vez al reparto por moneda. Una versión de
participación suma exactamente 10 000 puntos básicos. Se reparte por centavo
antes de filtrar la visibilidad. El límite de cobertura se aplica una vez
por persona y moneda en el perímetro institucional.

La imputación aprobada no excede el capital confirmado del recibo ni el
capital disponible de la obligación de origen al aprobar. Las aprobaciones
y reversos se serializan por institución. Una imputación revocada o de
recibo anulado deja de aportar al subtotal vigente. La referencia, la
evidencia y sus decisiones permanecen trazables. El enlace no muta el
principal, las asignaciones originales ni el mayor.

## Candidato 228 · Evidencia de reportes

El vínculo explícito de cobranza se graba con el recibo y conserva el mismo
préstamo, empresa y sucursal. La clave idempotente identifica también la
gestión cuando se indica. Anular un recibo conserva el vínculo. Los traslados
de sucursal y las observaciones de mayor de 228 conservan su evidencia.
El mayor y el auxiliar de Préstamos se guardan desde una misma lectura.

## R4 · Lecturas y fechas de reportes

Los cortes bancarios respetan la fecha en que se conocieron los asientos,
importaciones, cierres y vínculos. El mayor histórico de Préstamos usa fecha
operativa, hora de la captura y la cuenta de control vigente en ese instante.
Las altas de clientes mantienen la sucursal y la visibilidad vigentes. La
concentración se calcula después de aplicar visibilidad y separa monedas.
El capital con evidencia incompleta no produce una efectividad estimada.

## R4.1-B · Período y autorización de programaciones

En los reportes genéricos, una fecha final sin inicio toma el primer día
del mes del corte. Pantalla, PDF, XLSX, CSV y entrega programada comparten
esa resolución y rechazan el rango efectivo invertido. Los importes y
reglas de los lectores canónicos conservan su contrato.

Programar un lector exige que su consulta aplique la sucursal autorizada.
Cada sucursal del lote y cada destinatario conservan su autorización
actual en consulta, generación y descarga. Las vistas institucionales
sin alcance atómico por sucursal y los canales confidenciales C5/C6
quedan fuera de la distribución automática.

## R4.1-B · Evidencia requerida para promoción

La promoción exige el replay del historial y la restauración de un baseline
limpio en clústeres desechables. Verify 135 se ejecuta sobre el replay con
su ledger histórico. En una restauración compacta se comprueba el asiento
único `baseline_v227`, sus huellas y las guardas del rol runtime. Las pruebas
estáticas y los ensayos con fixtures HTTP se registran según su alcance.

La separación efectiva de Admin004 exige principal 227 real y credenciales
separadas para dueño, runtime, panel y puente. El panel y el puente carecen
de acceso a los libros y comandos privados de liquidación. La clave de
firma y la escritura de observaciones del banco de prueba quedan fuera del
acceso directo del runtime. [Validación requerida](R41B_CERTIFICATION.md).

## R4.2-A.3 · Intereses por transferencia simulada

Una orden emitida o incierta conserva su reserva y no puede reenviarse.
Solo la última evidencia autenticada permite confirmar el asiento. El
bruto equivale al neto bancario más la retención. Una devolución confirma
compensación, conserva el historial y reabre el ciclo. El proveedor y la
cuenta de salida deben pertenecer al entorno sintético habilitado.

## R4.2-A.2.1 · Liquidación candidata en efectivo

Una reserva o liquidación eficaz excluye una acreditación simultánea del
mismo ciclo. El pasivo baja por el bruto. La gaveta baja por el neto y la
retención se registra por la diferencia. La restitución compensa las tres
partidas con la regla original y reabre el ciclo sin alterar Ahorros ni el
gasto devengado. Las piezas monetarias deben coexistir al confirmar la
transacción. [Contrato y evidencia pendiente](R42A21_CASH_INTEREST_SETTLEMENT.md).

## R4.2-A.2 · Reserva candidata

Una reserva vigente excluye la acreditación interna que se solape con su
período y cuenta. Las escrituras concurrentes se ordenan por cuenta y por
testigo MVCC. La reserva no cambia saldos, pasivos, Caja ni asientos. El
reporte presenta el reservado como parte del pendiente por moneda.

## R4.2-B · Lectura de cortes, denominadores y evidencia

La ausencia de observación de un préstamo en uno de dos cortes existentes
produce cero de aporte al agregado de ese corte. No implica un saldo
individual en cero ni una recuperación. Los porcentajes de captaciones se
calculan sobre titulares visibles en la misma moneda. El interés pendiente
por sucursal se deriva de hechos 173 por fecha operativa y se contrasta
con el mayor por rol. Una vista histórica conserva las fechas y límites
de la fuente de cada dato.

## R4.1-A · Fechas, saldos y lotes de sucursales

Un saldo de depósitos por sucursal se toma de los movimientos inmutables de
las cuentas asignadas a esa sucursal. La contrapartida se toma de la sucursal
de la línea asentada, incluso cuando el asiento se originó en otra. Los
cortes sin base simultánea de mayor y auxiliar conservan esa separación.
Los saldos de provisiones se muestran como acreedores netos del rol contable y
la ausencia de cobertura de adopción deja apertura o cierre en blanco.

Cada lote de programación confirma todas las filas en una transacción. La
clave principal reserva el lote y las claves derivadas vinculan su conjunto de
sucursales. Cada archivo mantiene una sucursal, un destinatario y la
revalidación existente de 223. Los cambios de contexto o de sucursal no
habilitan buscar personas sin acceso al conjunto completo.

## R4 · Reglas de consolidación de evidencias

Un corte histórico exige fecha y correspondencia verificable de origen. Ahorros
conserva el control institucional del mayor por moneda hasta demostrar la
correspondencia por sucursal con ambos auxiliares. Una entrega automática usa un
lector autorizado, sucursal fija y membresía del destinatario con revalidación.
El catálogo de programación y la paginación excluyen reportes sin autorización.
Los derivados de Cumplimiento restringidos se entregan desde su canal y
conservan el vínculo a la revisión y al sello cuando aplica.
[Catálogo y condiciones de cierre](REPORTS_R4_INSTITUTIONAL_CATALOG.md).

## Reportes programados · R3.1-C

La programación de un reporte jamás amplía el alcance del programador ni
del destinatario. Solo el destinatario autenticado descarga su propia
proyección. Toda ejecución y entrega exige la membresía, sucursal,
autorización, filtros y formato registrados. La descarga revalida las filas.
La revocación y la cancelación invalidan los archivos. ROS, RTE e
investigaciones permanecen en sus canales confidenciales.
[Contrato](REPORTS_R31C_SCHEDULING.md).

## R3.1-A · Conciliación, fiscal y auditoría

Los totales de auxiliares se separan por moneda y rol. Un rol ausente conserva el mayor indeterminado. El registro fiscal interno conserva moneda original, tipo, estado y naturaleza. La lectura de SoD aplica su alcance institucional, permiso de dominio y protección de expedientes.
[Matriz y fuentes](REPORTS_R3_INSTITUTIONAL_MATRIX.md#r31-a--fuentes-verificadas-y-límites).

## R3 · Visores nativos y reserva de expedientes

La publicación de enlaces del Centro exige autorización desde el servidor.
El acceso al enlace nunca sustituye las guardas del módulo. C5/C6 mantiene
sus expedientes y metadatos en el canal confidencial. La cobertura de listas
preserva estados incompletos. Los resúmenes fiscales internos no representan
presentación y los archivos operativos se auditan sin persistir su contenido.
Los exportadores consultan los filtros aplicados y conservan moneda, cortes
y alcance de la fuente. El diario y el mayor rechazan el rango que supera
el límite de descarga. [Contrato](REPORTS_R3_INSTITUTIONAL_MATRIX.md).

## R2.4-E · Evidencia financiera prospectiva

El candidato encadena 218 → 219 → 220 → 221 → 222. Se conservan las
versiones históricas y sus huellas publicadas. Una imputación entre cuotas
distintas requiere un vínculo verificable. Coincidir en cuota ordinal,
importe o fecha por sí solo no constituye evidencia. Los extractos y sus
cruces registran evidencia y decisiones. Crear movimientos y asientos
corresponde a los mecanismos financieros canónicos. El puente de Admin
carece de permisos sobre objetos privados de 218–222.


## Cobertura analítica de garantías

Una valoración requiere método aprobado, respaldo documental y decisión de otro usuario. Asignaciones de un bien suman como máximo 100 % y se limitan a su moneda. Cada crédito se cubre hasta el importe del principal vigente. Las proyecciones carecen de efectos en préstamos y asientos. [Contrato](../database/staged/r24b-219/README.md).

## Grupos económicos

La pertenencia vigente procede de una versión expresamente aprobada por una persona diferente de quien la preparó. Un cliente tiene como máximo un grupo confirmado por fecha. La versión decidida y sus evidencias son inmutables. El reporte atribuye el principal de cada préstamo una sola vez en su moneda y carece de efectos financieros. [Contrato 218](../database/staged/r24a-218/README.md).

## Observaciones de cartera en Reportes

Cada observación 216 representa una lectura real en su fecha y zona horaria.
Capital y componentes contables comparten una instantánea y se confirman con
la auditoría. Un corte confirmado no admite corrección, borrado ni filas
posteriores. No reconstruir fechas ausentes con el estado vigente. La consulta
aplica sucursal observada y autorización actual. Los movimientos acumulados
de provisión conservan su naturaleza de componentes del mayor y se presentan
por moneda. [Contrato](REPORTS_R2_INSTITUTIONAL_MATRIX.md#observaciones-históricas-r23).

## Reportes institucionales y artefactos diferidos

Visor y exportación usan la misma fuente, filtros y universo autorizado. Importes de monedas diferentes conservan su identidad. Una fecha solicitada solo representa un corte histórico cuando la fuente lo permite. Los reportes confidenciales permanecen fuera del catálogo general.

Una exportación diferida exige identidad y sesión originales y la revalidación del alcance al generar, publicar y descargar. Las vistas operativas de la cola jamás entregan sus bytes o metadatos. Toda descarga está auditada. Los límites devuelven un error explícito y nunca entregan un archivo parcial. [Contrato R2](REPORTS_R2_INSTITUTIONAL_MATRIX.md#exportación-diferida).

El archivo publicado o descargado debe corresponder a la proyección autorizada actual, incluido enmascarado y alcance de filas. Los avisos son privados y carecen de datos del reporte. Ningún permiso de Admin sobre evidencias permite abrir los logotipos del visor.

Los cortes históricos requieren persistencia para la fecha pedida y autorización vigente. Los ratios contables con clasificación institucional solo se publican si existe una versión aprobada e íntegra para todo el período y denominador válido. La clasificación es exclusiva de Reportes.

## K6.1 · Frontera de autorización empresarial (212)

- La lectura privilegiada de instrumentos y firmas exige la identidad efectiva de las guardas internas. Conservar FORCE RLS, la ACL restringida y la comprobación del tenant. El predicado del trabajador devuelve elegibilidad en su ámbito; una variable SQL de sesión no otorga acceso privilegiado.
- Un débito empresarial requiere la autorización de la operación y solicitud exactas. Verificar el movimiento canónico, su contrapartida, la finalidad, el importe, la moneda y los identificadores de destino o préstamo. Validar el cierre y su devolución al concluir la misma transacción. La autorización conserva su historial y solo se consume una vez.
- La modalidad Mobile proviene de la sesión persistida validada con DPoP. Las rutas de preparación empresarial y las escrituras sobre cuentas, préstamos y operaciones relacionadas deben rechazar esa modalidad. Mantener las consultas autorizadas y el alcance de sucursal y cartera.

## Consolidación K6 · condiciones de habilitación

La lectura ampliada de una guarda empresarial debe estar reservada a una identidad interna que PostgreSQL pueda verificar. El consumo de una constancia debe corresponder con la operación y el destino o préstamo autorizados. Estos requisitos siguen pendientes de cierre en 211. [Hallazgos y alcance validado](customers/K6_BUSINESS_CUSTOMERS_CONSOLIDATION.md).

## Operaciones de ahorro de empresas K5-B (211)

- Cuentas, depósitos, transferencias y débitos de empresas solo con una política K5 aprobada y vigente con
  `operationsEnabled`; por omisión, apagado. Retirar y cerrar siguen disponibles con la política apagada.
- Un titular empresa entra en `customer_account_parties` solo con el vínculo de su contrato aprobado creado en la misma
  transacción; un contrato abre una sola cuenta. Activar exige otra persona y revalida contrato, producto y KYB.
- Cada débito de una cuenta de empresa consume una sola constancia de ejecución de la misma transacción, importe,
  moneda y acto compatible. Las constancias son de solo adición; una solicitud se ejecuta con la misma instrucción.
- Las guardas de 211 evalúan firmantes, poderes, límites, vigencia y modo de firma bajo bloqueo `FOR SHARE`, en orden
  de identificador. Su lectura de las tablas de 210 se habilita solo dentro de la guarda y se restaura al salir.
- Un mandato de empresa exige su instrumento aprobado y un límite no mayor que el del instrumento; revocar el
  instrumento suspende sus mandatos bloqueándolos antes que el instrumento. Ningún reintento evita la autorización.
- Cerrar una cuenta de empresa exige el acto `ACCOUNT_CLOSE` en la misma transacción y la devolución de fondos la aprueba
  otra persona. Afiliaciones de empresas siguen bloqueadas. Cuentas de personas: sin cambios observables.

## Ahorro empresarial K5-A

Las revisiones de productos, contratos, poderes y mandatos de ahorro empresarial son preparatorias. El esquema 210 conserva las guardas de cuentas y afiliaciones de empresa. Vincular una preparación a una cuenta o mandato financiero requiere K5-B y nueva autorización.
[Controles de K5-A](customers/K5A_BUSINESS_SAVINGS_FOUNDATIONS.md).

## Financiamiento empresarial K4-B (209)

- Préstamo y aval de empresa solo con una política K4 aprobada y vigente con `companyLendingEnabled`; por omisión, apagado.
- Un préstamo de empresa no nace ni pasa a `DISBURSED` sin una constancia de puertas sin FAIL de la misma transacción.
  Las constancias son de solo adición.
- Un contrato de empresa no es `SIGNED` sin las firmas que exige el modo de firma: misma versión, representantes
  distintos, poder vigente para `CONTRACT_SIGN`. Quien aprobó el préstamo no registra sus firmas.
- Un aval corporativo no se valida sin KYB aprobado del garante ni poder vigente `GUARANTEE_GRANT`.
- Cuentas y afiliaciones de empresa siguen bloqueadas. Préstamos de persona: sin cambios observables.
- Orden de bloqueo del desembolso: préstamo → contrato → poderes → cliente → período → Caja.

## Financiamiento empresarial K4-A (208)

- Los bloqueos `*_company_guard_201` siguen vigentes; nada de K4-A crea préstamos, desembolsos ni avales de empresa.
- Un producto sin revisión de elegibilidad es solo para personas. `loan_products` y `product_snapshot` no cambian.
- Análisis, elegibilidad, límites y firmas son de solo añadir; la base asigna versiones.
- Un límite de poder lo aprueba otra persona y solo cubre actos de un poder vigente. Aprobar una versión revoca la anterior.
- Hasta K4-B, `client_business_financial_analyses.loan_id` es nulo y `loan_contract_signatures` rechaza toda inserción.
  Una firma registrada nunca prueba validez jurídica.
- La readiness siempre devuelve `financialOperationsEnabled:false`. Sin política aprobada no hay umbrales.

## KYB de clientes empresa (K3)

- **Expediente:** el KYB reutiliza el perfil de debida diligencia, la evaluación C2 y el screening C3 del cliente
  empresa. No hay un expediente ni un motor paralelo.
- **Screening anclado:** una persona o entidad relacionada no cliente se verifica anclada al expediente de la
  empresa. La base exige una relación vigente.
- **PEP:** una PEP en la estructura exige diligencia reforzada en la evaluación de la empresa.
- **Determinación de beneficiarios:** no se aprueba con una participación sin identificar que pueda alcanzar el
  20 %.
- **Identidad entre sucursales:** comprobar a otra sucursal solo revela que existe un cliente con ese documento.
- **Sin operaciones financieras:** nada de K3 habilita operaciones financieras para empresas.

## Programa institucional C7

Todo cambio deja una revisión y un evento de auditoría. La validación es independiente y un hallazgo requiere sus remediaciones validadas. Los informes C7 excluyen datos, nombres y conteos de investigaciones y ROS.
[Controles](compliance/COMPLIANCE_C7_PROGRAM.md).

## Reportes regulatorios C6

Sin acceso por comodín, aprobación independiente, alcance C5 y RLS forzada.
La exportación interna y la constancia manual no representan transmisión ni
aceptación ante la UAF. Las ventanas RTE se calculan sobre hechos en efectivo
con una política aplicable y conversiones autorizadas.
[Controles](compliance/COMPLIANCE_C6_REGULATORY_REPORTING.md).

## Investigaciones C5

El alcance exige designación vigente, permisos expresos, todas las sucursales
y ausencia de conflicto con el sujeto. Owner y el puente de Admin quedan
excluidos. La alerta se refiere al hallazgo original. La cronología y las
evidencias son de solo adición. Una disposición requiere revisión por otra
persona y la misma versión vigente del procedimiento respaldado. Escalar
un caso no decide sobre fondos ni emite un reporte.
[Controles C5](compliance/COMPLIANCE_INVESTIGATIONS.md).

## Monitoreo transaccional C4

Los hallazgos no cambian estados financieros. La lectura de fuentes usa permisos
del invocador y la barrera confidencial. Una regla sin aprobación vigente
solo se puede simular. Se conserva la versión, referencia, fecha de corte,
evidencia y trazabilidad de cada hallazgo.
[Controles y alcance](compliance/COMPLIANCE_C4_MONITORING.md).

## Screening C3

Una coincidencia es candidata y no confirma identidad. Cobertura incompleta,
fuente desactualizada y ausencia de coincidencias tienen estados distintos.
La consulta no produce bloqueos ni modifica fondos, acceso o decisiones
financieras. Las decisiones sensibles son independientes e históricas.
[Alcance y controles](compliance/COMPLIANCE_C3_SCREENING.md).

## Cumplimiento C2 (198)

- La metodología empieza en borrador, requiere revisión independiente y solo
  se utiliza cuando está aprobada y vigente.
- KYC, metodología, desglose y evidencia quedan vinculados en una evaluación
  de solo adición. Una revisión nunca pertenece a quien preparó la evaluación.
- Un resultado C2 no aprueba relaciones, cambia decisiones KYC ni mueve fondos.
  La aprobación de metodología y evaluación tampoco acredita alta gerencia PEP.
- Admin004 conserva la separación de bases y carece de privilegios de KYC y C2.
[Contrato C2](compliance/COMPLIANCE_C2_DUE_DILIGENCE.md).

## Cumplimiento (197) —2026-11-25

- **Acceso confidencial:** a casos y ROS solo lo abre una designación de oficial vigente, confirmada por otra persona
  y con membresía activa (`compliance_confidential_actor_197`).
  - Ningún permiso, rol ni el comodín `*` del Owner lo concede.
  - Toda tabla confidencial nueva se protege en su migración con `compliance_protect_confidential_table_197`.
- **Confirmación de terceros (213):** quien preparó una propuesta puede confirmarla con el permiso de propuesta
  si la persona designada es otra. Confirmar una propuesta ajena requiere el permiso de confirmación.
  Si el proponente se postuló, su propia designación requiere confirmación de otra persona. La regla protege
  la identidad de la persona designada y no se extiende a decisiones de perfiles, políticas o expedientes.
- **Decisiones de otra persona:**
  - un perfil regulatorio y una política los decide alguien distinto de quien los propuso o preparó;
  - una condición regulatoria determinada no se aprueba sin evidencia.
- **Nada se presume:** ni obligada ni exenta. Una obligación pendiente de confirmar no se activa sola.
- **Conservación (Ley 155-17 art. 43):**
  - los registros rechazan borrado ordinario mediante permisos y disparadores, también para el dueño con guardas
    activas. El dueño con DDL y el superusuario pueden cambiar el control. La cadena interna por sí sola no
    detecta la eliminación de su último tramo;
  - su bitácora no es `audit_logs` ni entra en su depuración de 24 meses;
  - los eventos confidenciales van en su propia cadena, para que la general no muestre huecos.
- **Sin plan comercial:** Cumplimiento no pasa por la puerta de módulos opcionales.

## Evaluación crediticia versionada

Una evaluación guardada es evidencia histórica de un préstamo. Cada escritura
agrega una versión con autor, motivo, revisión de términos e instantánea
verificable. El servidor calcula y registra los indicadores por moneda con los
resultados del simulador capturado. La lectura conserva esos indicadores y la
evaluación no participa en las decisiones de aprobación o desembolso.
[Contrato del módulo](../frontend/docs/CREDIT_ASSESSMENT.md).
El perfil del cliente o socio es la fuente del sueldo vigente. Una evaluación que
lo usa conserva el valor y la versión utilizados de forma histórica. La
solicitud solo consulta el perfil; actualizar el sueldo requiere el permiso
específico y una nueva versión del perfil.

## Excepciones de conciliación —2026-11-23

Revisar, anotar o listar duplicados nunca cambia importes, cobros, reversos ni asientos. «Resuelta»
cita un reverso o asiento existente de la misma empresa. El historial de una excepción sale de la
bitácora de solo añadir; no hay copia paralela. El nombre del cliente en hallazgos y duplicados
exige `clients.view`. Un duplicado se corrige anulando el cobro por su flujo.

## Cierres de Caja y arqueos activos (195) —2026-11-22

Ningún cierre de Caja llega a `SUBMITTED`/`CLOSED` con un arqueo `OPEN` o `DECLARED` con bloqueo vigente
en su alcance: jornada por caja o jornada, custodia por bóveda (arqueo de bóveda) u oficial, día de bóveda
por sucursal y moneda. La regla vive en `cash_audit_closure_blocker_195`; servicio y disparadores la
comparten. El arqueo toma el candado de la sucursal exclusivo y el cierre compartido, siempre **antes** de
bloquear caja o bóveda. Un cierre nuevo de Caja usa la misma función. El rechazo nombra solo el código del
arqueo y nunca mueve dinero, asientos ni diferencias.

## Transferencias194 —2026-11-14

Dentro de una empresa/operadora única, titulares distintos pueden transferirse entre sucursales bajo las reglas canónicas existentes. Misma moneda, titulares válidos, RLS sobre ambas sucursales, reservas, límites y aprobación independiente permanecen obligatorios. El pasivo se debita en origen y acredita en destino; no es captación/retiro externo y no se añaden cuentas puente. Los cortes anteriores conservan su contexto histórico.

## Depósitos por transferencia y cheque (189) —2026-11-10

Registrar una transferencia o un cheque nunca acredita ni reserva: lo pendiente no es saldo ni disponible. Solo la
confirmación de otra persona (sin excepción OWNER, también en la base) crea, en una transacción, el hecho
`CUSTOMER_ACCOUNT_BANK_DEPOSIT` con dos líneas exactas (hoja del banco receptor y pasivo de depósitos), el crédito
`BANK_TRANSFER_IN` o `CHECK_DEPOSIT` y su MOV. El banco receptor es de la sucursal y moneda de la cuenta. Una referencia
por banco y un cheque (banco, cuenta, número) no se repiten entre los registros vivos. Rechazo, devolución y
vencimiento no mueven dinero. Un reverso posterior reserva fondos al pedirse y lo aprueba otra persona; sin fondos es
una incidencia sin dinero, nunca un sobregiro. Depósitos, reversos y comprobantes no se borran.

## Reporte de movimientos: detalle y archivo iguales —2026-11-10

El detalle y el archivo usan la misma consulta (`movementQuery`): mismas filas, mismo orden y mismo saldo posterior.
El saldo posterior se calcula sobre todos los movimientos de la cuenta en el período antes de aplicar tipo y estado. El
resumen solo admite filtros de cuenta. Consultar no escribe; exportar solo añade su bitácora con todos los filtros.

## Comisión de mantenimiento (188) —2026-11-10

Un cobro de comisión lo registra solo el ejecutor técnico `account_fee_executor_188()`, una vez por cuenta y mes cerrado,
con el importe, la exención y el saldo al cierre que la base recalcula. Nunca deja la cuenta por debajo de su mínimo ni
crea deuda: sin disponible, no se cobra y queda anotado. `FEE_DEBIT` exige su hecho `ACCOUNT_FEE_CHARGE` (pasivo contra
`CUSTOMER_ACCOUNT_FEE_INCOME`) o, como compensación, el inverso de una devolución aprobada por otra persona. Tarifas,
cobros, devoluciones y comprobantes no se borran; una tarifa nunca rige hacia atrás y la decide otra persona, sin
excepción OWNER.

## Cierre de cuentas con saldo —2026-11-10

El saldo mínimo solo deja de exigirse para la cuenta cuyo cierre está `PROCESSING` (nunca llega al COMMIT) o `PENDING`
con su reserva vigente por todo el saldo; nadie más lo evita. Un cierre `COMPLETED` exige la cuenta `CLOSED`. La entrega
es siempre un retiro o una transferencia existentes, con sus reglas, aprobación y comprobantes. Un cierre no se borra
ni cambia sus datos; hay un solo cierre abierto por cuenta.

## Reporte de movimientos de cuentas —2026-11-10

Cada movimiento cuenta en su fecha operativa; un reverso nunca resta en la fecha del original. Saldo inicial + neto =
saldo final, ambos con las funciones canónicas de 162. Tipo y concepto salen de `movementKind`/`movementConcept`: un
tipo de movimiento nuevo se clasifica ahí. El archivo es completo o 422; sin bitácora no hay archivo; la nota del
operador no sale. Una pantalla que consulta con filtros cancela la consulta anterior antes de lanzar otra.

## Versiones de productos de cuentas —2026-11-10

Publicar una versión nunca cambia las cuentas abiertas ni las solicitudes pendientes: cada una usa la versión con la que
se pidió (`product_version_id`). Toda regla nueva de producto se lee de la versión de la cuenta, nunca de la vigente.
Una versión nueva parte de la vigente completa; un formulario que omita un campo lo pondría en null. Con
`expectedVersion` distinto de la vigente no se escribe nada (409).

## Inactividad de cuentas —2026-11-09

La inactividad solo marca y avisa: no cambia estado, restricción, capacidades, saldos, intereses ni asientos. Su
única definición es `account-dormancy.ts`; listado, filtros, totales, archivo y avisos la reutilizan. Solo cuenta la
actividad del titular: un tipo de movimiento nuevo que inicie el titular debe añadirse ahí, y los automáticos
(intereses, débitos automáticos) y las correcciones nunca cuentan. Un aviso de inactividad se revalida al entregar y
lleva la fecha de inactividad en su clave; esas claves están en el patrón de recordatorios que protege la retención.

## Reporte de saldos de cuentas —2026-11-09

Listado, totales y exportación de cuentas usan la misma condición (`accountListCondition`) y los saldos de las
funciones canónicas de 162; un reporte nuevo de cuentas no calcula saldos por su cuenta. Los totales van por moneda.
El archivo es el resultado completo o un 422 que pide acotar, nunca un recorte silencioso; se audita en la misma
transacción y sin bitácora no hay archivo. Sin `clients.view` no sale el nombre del titular; nunca sale su documento.

## Nombre visible del cliente —2026-11-25

El nombre de un cliente sale solo de `clientNameSql`/`clientSearchTextSql` (SQL), `clientDisplayName` (Node) o del pipe
`clientName` (Angular). Ninguna consulta ni pantalla nueva compone `first_name` y `last_name` por su cuenta: en K1 el
nombre de una empresa no los tiene. Los documentos emitidos conservan su snapshot.

## Supervisión de funciones —2026-11-09

El informe SoD solo lee: no escribe, no bloquea ni cambia políticas. Exige alcance de toda la empresa y sin cartera, y
omite (y dice) los controles de dominios sin permiso. Un ejecutor técnico nunca cuenta como «misma persona»; un actor
ausente es «sin evidencia», nunca «separadas». Un control nuevo entra solo si sus actores salen de columnas escritas por
el flujo, no de la bitácora.

## Ajuste formal de Caja —2026-11-09

Nadie ajusta formalmente la gaveta de la que es responsable, salvo el propietario (F2, autorizado). Es una restricción
de identidad, como la revisión de diferencias: combinar roles no la relaja. Las compensaciones que crea el sistema no
pasan por esta regla.

## Pagar cuentas por pagar —2026-11-09

Toda vía que acredite banco o Caja para pagar un gasto exige `accounting.journal.post`: pago posterior por banco, pago
por Caja y registro de un gasto ya pagado. Una vía nueva de pago comprueba el mismo permiso en el backend (C-07).

## Diálogos largos —2026-11-08

Un diálogo con contenido largo usa `form-modal` + `panel-body`; nunca un alto calculado a mano para el cuerpo
(`calc(88vh - Npx)`): si no coincide con cabecera y pie, el final del contenido queda bajo el pie y no se alcanza.

## Saldo de la ficha del préstamo —2026-11-08

`balance` (servidor) y la suma de lo pendiente de las cuotas activas deben coincidir; lo comprueba
`postgres-loan-overview-consistency`. Un dato de prueba que inserta pagos debe aplicarlos a cuotas, o la ficha se contradice.

## Contenedor con scroll que también es rejilla —2026-11-07

Un bloque que es rejilla y a la vez se desplaza con alto limitado usa `grid-auto-rows: max-content`: si no, sus filas se encogen al mínimo y una lista con scroll propio queda en 0. No arreglarlo con alturas fijas por campo.

## Documentos incrustados y CSP —2026-11-07

Un documento propio se incrusta con `srcdoc` y `sandbox=""`, nunca con `blob:` o `data:` en un `iframe`: la CSP de producción (`frame-src 'self'`) los bloquea. No relajar `frame-src` para un visor.
Antes de cambiar un visor, probarlo con `E2E_EDGE_HEADERS=1`: el servidor de desarrollo no envía esa política.

## Privacidad del trabajo en navegador (R-03) —2026-11-06

No guardar borradores sensibles ni nombres/referencias de expedientes recuperables entre
sesiones en localStorage/sessionStorage. Recuperación únicamente con usuario, empresa,
sesión y generación vigentes; callbacks anteriores no pueden escribir ni descartar el
trabajo de la identidad siguiente. Invalidación central y selectiva, sin borrar claves de
otras aplicaciones ni destruir trabajo por un logout cancelado. No modificar por esta
limpieza los contratos de idempotencia financiera o Billing.


## Sesión DPoP entre pestañas —2026-11-06

`DPOP_NONCE_MISMATCH` no significa sesión terminada: se firma de nuevo una vez con el nonce devuelto
y nunca provoca una renovación por sí solo, porque renovar rota el nonce de las demás pestañas.
El nonce se guarda antes de una navegación completa y antes de anunciar una sesión; solo se escribe
sobre la clave propia aún guardada. No debilitar la comprobación del nonce en el servidor para
resolver un fallo de sincronización. Una pestaña invalidada no cambia de identidad sin recargar.

## Caja: leer no es operar —2026-11-06

`cash.view` solo consulta: una escritura exige un permiso de operación o comprueba en el servicio que la persona es la responsable. El efectivo entra y sale de una caja solo por quien responde por ella: cobro, movimiento, devolución y desembolso, también frente a `OWNER`, `cash.sessions.review` y `cash.reconciliation.bypass`. Quien no responde por la caja solo corrige, con su permiso: ajuste formal, reverso de movimiento o de desembolso y anulación de cobro.
`COLLECTOR` y `portfolio.assigned` limitan a la cartera; atender varias carteras es del rol `CASHIER`, no una excepción de un rol limitado. Combinar roles no relaja el límite.

## Destino de entrada según permisos —2026-11-06

Una guarda que rechaza nunca redirige a una ruta fija: usa `landingPath`, porque esa ruta podría rechazar también y provocar un bucle que cuelga la pestaña. Cada entrada de
`core/landing-route.ts` usa el permiso de la guarda de su ruta; el último recurso, `/perfil`, no exige permiso. El destino es de navegación: el backend sigue decidiendo los permisos.

## Autorización contable —2026-11-06

Contabilidad es institucional: la cartera asignada no la limita; la sucursal autorizada y la empresa sí. Una lectura que abre el alcance a
toda la empresa exige antes `canViewAll`. Un agregado también es información: no devolver uno parcial como si fuera global. Una consulta que parte de `branches` no
está filtrada por RLS: acota la sucursal en el servicio. Toda ruta GET contable nueva entra sola en la prueba de no interferencia. Cerrar o reabrir un período, también en blando, exige `canViewAll`. Consultar nunca escribe ni entrega archivos. Quién cerró o reabrió y por qué exige acceso a todas las sucursales en cualquier vía de lectura: lista, bitácora, libros y exportaciones (`closing-privacy.ts`). Un campo nuevo de un período no sale solo a un usuario limitado. El nombre del cliente exige `clients.view` y la
metadata de auditoría, `audit.view` sin cartera asignada.

## Alcance de cartera en rutas por identificador —2026-11-05

RLS separa empresa y sucursal; la cartera asignada la decide la aplicación. Toda ruta nueva con un cliente o préstamo
por identificador usa `client-scope.ts` o una regla equivalente, y fuera de alcance responde 404 como un inexistente.
Toda ruta de Cuentas con una cuenta u operación por identificador lleva `accountReadScope` o `accountWriteScope`; una
prueba recorre el router. Ver admite cualquiera de las dos cuentas de una transferencia; decidir exige la cuenta de la
que sale el dinero: el origen en la transferencia y el destino en su reverso.

## Selectores y calendarios propios —2026-11-05

El panel nunca guarda valor propio: lee del control nativo y escribe en él con eventos `input` y `change`.
Elegir la opción vigente no emite eventos. Sus teclas, clics y búsqueda no llegan al formulario ni al modal.
Un gesto antes de cargar el chunk diferido espera y abre el menú propio; si la carga falla, se abre el del sistema
y el siguiente gesto la reintenta. El control sigue operable en todo caso.

## PDF de contratos —2026-11-04

Un diseño de contrato ya emitido no se modifica: su PDF se reconstruye y se valida por SHA-256.
Cualquier cambio visual es una versión nueva de `pdfLayoutVersion`. El diseño solo presenta: no
cambia palabras del texto ni calcula importes.

## Correo al cliente —2026-11-03

- El correo nunca confirma, revierte, repite ni bloquea una operación: se lee de la auditoría tras el
  COMMIT y sale fuera de transacción. Una operación revertida no produce correo.
- El correo no es obligatorio para operar, salvo la política explícita `requireClientEmail`.
  Sin correo válido: `NO_RECIPIENT`, nunca enviado ni error SMTP. Agregarlo no reenvía el pasado.
- `client_communications` no guarda correo completo, cuerpo ni PDF. Sin DELETE para el runtime; un
  resultado final no retrocede. `dedup_key` impide duplicar; es «al menos una vez».
- `ACCEPTED` significa aceptado por el servidor SMTP, nunca entregado ni leído.
- Activar un aviso solo cuenta hechos posteriores. Cliente, nombre y correo se leen de `clients`: un
  socio es el mismo cliente. El aviso de anulación solo sale si el comprobante salió.
- Plantillas: solo texto y variables del evento; los datos se escapan y no se expanden dos veces.
- En producción, el SMTP de una empresa no conecta a redes internas ni puertos ajenos, también tras
  resolver DNS; `SMTP_ALLOWED_PRIVATE_HOSTS` es la excepción explícita de una instalación propia.

## Socios y cumplimiento guiado —2026-11-02

- `MEMBERS` conserva atomicidad, huella, reservas y unicidad institucional; el código
  de sucursal solo identifica visualmente. No comparte contador con AHO.
- Cambiar formato afecta nuevas asignaciones; afiliaciones finalizadas conservan
  su referencia. Replay de registro recupera el hecho, nunca lo reactiva.
- Preparar un perfil no lo aprueba. OWNER no revisa su propia versión; el backend
  conserva última versión, conflicto, declaración vigente, revisión única y auditoría.
- Cola, revisores, países y borrador de navegación no conceden elegibilidad de ahorro,
  acceso financiero, pertenencia a otro tenant ni facultades administrativas.
-184 y Admin004 permanecen inmutables.185 queda también inmutable tras certificarse.
  Bases persistentes no actualizadas por esta tarea.

## Cliente, socio y titular —2026-11-01

Registrar un cliente no registra una afiliación ni abre una cuenta. Las tres
relaciones conservan sus IDs/contratos y no requieren duplicar personas. El
preflight orienta, no reserva número/cupo ni aprueba. Un borrador del router no
puede aportar tenant, autoridad, revisión ni decisión. Solicitud y aprobación
revalidan los requisitos actuales en backend/PostgreSQL; la numeración sigue el
asignador canónico existente, sin nuevas series por producto/sucursal/persona.

## Solicitud de ahorro en revisión

Con la declaración inicial ENABLED en PENDING_REVIEW, vigente y sin NEEDS_INFO,
REJECTED o CANCELED de Admin, el backend rechaza ENABLED/DRAFT (409) sin escribir;
el replay idempotente y la suspensión voluntaria siguen permitidos. La interfaz no
decide: refleja `request`. Esto no concede ni retira elegibilidad.

## Lectura privada portable —2026-11-01

El acceso sigue exclusivamente en el custodio público. Todo adaptador debe fijar
cada ancestro por descriptor y negar symlinks, hardlinks, permisos/propietarios
incorrectos, archivos no regulares o evidencia distinta del snapshot. Compatibilidad
macOS no autoriza rutas públicas ni acceso Admin al almacenamiento. Python del sistema
solo en Darwin, aislado y acotado; ausente/incompatible implica denegación. No hay
modo de pruebas que omita integridad ni constancia humana.


## Panel Admin: proyecto independiente —2026-10-31

El frontend, backend y schema propios del panel se mantienen exclusivamente en
`/Users/wilmegonzalez/Documents/GitHub/algocredito-admin`.
No editar ni reconstruir Admin en este checkout público. Aquí permanecen el
API público, workers, Financial Core, historial principal, puente SQL y custodio
documental. Las utilidades compartidas necesarias se copiaron al proyecto Admin.
Las pruebas cruzadas se componen en temporales desde ambos checkouts; no hay
imports runtime ni fuentes enlazadas entre proyectos. [Guía Admin](../../algocredito-admin/README.md).


## Elegibilidad de ahorro (180)

Captar ahorro exige dos llaves distintas: base jurídica (declaración OWNER174 o firma161) y
decisión de plataforma de AlgoCrédito Admin en `account_platform_eligibility_decisions`.
La empresa solicita; nunca se concede, suspende ni revoca a sí misma. Solo el contrato definer
`platform_admin_savings_eligibility_decision_180`, desde el puente y con actor/roles Admin,
solicitante ≠ aprobador ≠ ejecutor y secuencia esperada exacta, escribe decisiones; el runtime
público solo las lee y no ejecuta funciones de plataforma. Decisiones append-only también para
el dueño; `LEGACY_TRANSITION` solo la escribe la migración180. Una concesión se liga a la
declaración vigente exacta: renovarla exige otra revisión. Suspender, revocar o vencer bloquean
operaciones nuevas en la misma admisión SQL y conservan saldos, historia y devoluciones; nunca
modifican movimientos, asientos ni acreedores. La prohibición firmada sigue prevaleciendo.
Despliegue: `migrate.sh` repone los privilegios oficiales antes de su verificación final y
después comprueba privilegios efectivos (`lib/effective-privileges-check.sql`): ningún SECURITY
DEFINER ejecutable por PUBLIC, runtime no dueño y sin vías de decisión de plataforma; `restore.sh`
ejecuta la misma comprobación tras `--no-privileges`. Una migración o verify certificados no se
editan para acomodar el orden.
[Contrato](SAVINGS_PLATFORM_ELIGIBILITY.md).

## Autoridad de plataforma y recuperación de cuentas

Aprobar, rechazar o revocar una institución como plataforma solo ocurre por el contrato179 del
puente Admin; el runtime público no tiene privilegio sobre `reviewed_by_platform`,
`review_reason` ni `ended_by_platform`, y la API interna HMAC no decide ni sirve evidencia.
Una cuenta de empresa nunca equivale a un administrador de plataforma. La identidad de acceso
es global: ninguna empresa cambia correo, usuario o contraseña de quien pertenece (activo o no)
a otra. Un cambio de correo invalida los enlaces de recuperación vivos y abre un enfriamiento de
soporte. Una operación crítica de Admin exige aprobación vigente, aprobadores activos y una
autoridad no concedida por otro participante; nadie la usa sobre su propia cuenta. Soporte nunca
conoce tokens, contraseñas ni secretos de factor; no hay suplantación ni bypass permanente.
[Informe](ADMIN_SECURITY_AUTHORITY_AUDIT.md).

## Evidencia institucional privada

Admin no lee el directorio documental ni recibe sus grupos o montajes. Solo el proceso
público custodio resuelve rutas registradas, con alcance firmado, nonce durable y
snapshot tenant/vínculo/documento/versión vigentes. Ningún hash sustituye examen jurídico.
La constancia es append-only y pertenece a actor/sesión y conjunto exactos; verificación
fallida invalida constancias anteriores aun si se restauran bytes y exige nuevas descargas.
Aprobar exige autoridad y reauth actuales, independencia, integridad, constancia vigente,
auditoría e intención/recibo, y ejecuta solo las guardas176/177/179. No hay permisos
financieros adicionales, activación de Ahorro, ni equivalencia a licencia regulatoria.
Canal, credencial o protocolo inválidos bloquean; no existe flag de bypass.
[Contrato](ADMIN_INSTITUTION_EVIDENCE_REVIEW.md).

## Recuperación pública de contraseña

Solo el hash SHA-256 del token se guarda; el token viaja en el fragmento del enlace y en el
cuerpo JSON, nunca en URL de servidor, registros, auditoría ni respuestas. Un uso, vigencia breve,
el último enlace reemplaza a los anteriores y el consumo es `FOR UPDATE`. La solicitud responde
igual exista o no la cuenta y emite/envía después del COMMIT; topes por cuenta e IP no cambian la
respuesta. El enlace usa el origen configurado (`WEB_URL`), nunca `Host`. Completar incrementa
`auth_version` (todas las sesiones) y no toca MFA, passkeys, estado de cuenta ni membresías.
Sin entrega de plataforma configurada no se emiten ni consumen enlaces. Un fallo SMTP nunca se
registra como enviado; solo se reintenta antes de que el servidor pudiera aceptar el mensaje.
Las rutas son públicas en el interceptor: sin credenciales, DPoP ni redirección al acceso.
[Contrato](../backend/docs/PASSWORD_RECOVERY.md).

## Passkeys del panel administrativo

Las credenciales del panel viven en Admin; una llave pública/de empresa no autentica
administradores. RP y origen configurados, firma, verificación del dispositivo,
challenge ligado y de un solo uso, estado/versión/corte de sesión se verifican en
backend. Primera inscripción exige contraseña+TOTP reciente; no hay alta anónima ni
recuperación por omisión. Gestionar una llave es una operación propia, con CSRF e
identidad reciente; revocarla invalida todas las sesiones del administrador y conserva
el historial. La alternativa contraseña+TOTP sigue vigente. [Contrato](ADMIN_PANEL.md).

## Validación y PATCH

Una actualización de biblioteca no autoriza cambiar contratos financieros. En un PATCH,
un campo ausente no materializa defaults ni modifica valores persistidos; undefined,
null, vacío y valores explícitos conservan sus reglas diferenciadas. Los defaults de
creación no se reutilizan como cambios implícitos. Límites, identificadores, fechas,
refinamientos y coerciones deben conservar equivalencia antes de certificar el cambio.
[Adaptación de seguridad autorizada](../backend/docs/ZOD4_SECURITY_COMPATIBILITY.md).



## Cierre mínimo MVP productivo —2026-10-29

- Una variable APP_PROCESS_ROLE no exime al API público de AlgoBack: solo el entrypoint
  Admin inicializa la marca interna. El panel rechaza secretos/conexiones privilegiadas
  del público y credenciales AlgoBack; nunca hereda sus poderes financieros.
- Sin entrega configurada no se emiten ni consumen tokens de recuperación, desde API
  pública o Admin. La interfaz sigue la disponibilidad del backend, sin autorizarla.
- Archivos privados y aprobación institucional bloqueados explícitamente en backend;
  no conceder lectura del directorio público ni retirar guardas176/177.
- El ensayo de un respaldo pareado exige ambos archivos y cotejo de recibos/intenciones;
  no aceptar un SHA válido como prueba suficiente de consistencia entre bases.
- Los dos paquetes productivos deben verificar su contenido y provenir del mismo commit
  limpio. El override dirty solo pertenece a selftest, no a producción.

## Panel privado de plataforma (principal179 / Admin1)

- El upgrade Admin no cambia automáticamente dominio, redes permitidas, certificados ni
  credenciales. La instalación/configuración privada es explícita, se valida y respalda;
  si no está lista, el API queda en loopback y el pendiente se informa. No se sustituye
  la verificación de VPN/TLS real por un resultado local ni se publican accesos provisionales.

- El API del panel escucha solo en loopback; en despliegue privado exige `ADMIN_ALLOWED_CIDRS` válida, HTTPS y
  cookie `__Host-` Secure. Nunca lee `X-Forwarded-For`; `X-Real-IP` solo desde `ADMIN_TRUSTED_PROXY` local.
- El proceso del panel no posee secretos del API público (JWT_SECRET, MFA_ENCRYPTION_KEY…): se niega a arrancar.
  Credenciales de empresa (Bearer/DPoP) no autorizan nada en el panel; identidades del panel no son `users`.
- Ningún administrador ACTIVE sin MFA; sin credenciales por omisión; alta inicial solo por CLI local explícita.
- Quien solicita una operación del panel no la aprueba ni la ejecuta (CHECK + guarda); un reset de MFA exige
  verificación de identidad registrada por otra persona; historia y bitácora del panel append-only.
- Nadie cambia sus propios roles o estado; siempre queda un SUPERADMIN activo.
- Runtime público solo conecta a principal; runtime administrativo solo a Admin; puente explícito solo a
  principal con concesiones acotadas. CONNECT heredado de PUBLIC no puede anular ese aislamiento.
  Ninguno es dueño/migrador, elevado, BYPASSRLS ni miembro de otro rol. El puente no lee finanzas,
  hashes de contraseña ni secretos TOTP públicos. Las identidades/sesiones del panel no viven en principal.
- Una acción entre bases tiene intención administrativa durable antes de su efecto; el efecto y recibo
  principal son atómicos e idempotentes. Confirmación administrativa posterior recuperable, nunca se
  cancela una acción ya aplicada ni se cambia su actor para ocultar un resultado incierto.
-178/preflight/verify/checksums/baseline son inmutables.179 exige copia cotejada si hay historia del panel,
  bloquea las tablas durante el cotejo final y no altera historia financiera. Importar no reactiva sesiones
  antiguas, no mezcla historias destino ni sustituye la clave MFA original.
- Tokens de recuperación: solo SHA-256, un uso, ≤2 h; nadie más que el titular fija la contraseña; sin
  contraseñas temporales. Quien participa en un reset de MFA no inicia la recuperación del mismo usuario.
- Despliegue Admin independiente: paquete propio sin secretos, `.env` ni dependencias de
  desarrollo; producción solo desde un commit limpio (`gitDirty=false`). El instalador nunca
  migra la base principal, exige principal179 antes de tocar Admin y no cambia nada sin root,
  `--apply` y `--confirm <slug>-admin`. Usuario Linux `<slug>-admin` fuera del grupo público.
  `APP_PROCESS_ROLE` solo lo fija el proceso Admin; el API público rechaza arrancar con él.
  La salud de una activación incluye la identidad del proceso (release activo). En producción
  el correo de plataforma nunca es `spool`. Sin DOWN: tras migrar, corregir hacia delante o
  restaurar el par de respaldos coherente de ambas bases.
- El panel no crea suscripciones pagadas, precios, cobros ni facturas, ni modifica saldos, préstamos, asientos,
  obligaciones, acreedores u operadoras con historia. Aprobar una representación no habilita Ahorro.
[Contrato](ADMIN_PANEL.md).

## Institución operadora única y atribución histórica

- Un tenant tiene una única entidad jurídica financiera; el suscriptor conserva su
  identidad comercial en AlgoBack y no se convierte en acreedor por pagar la licencia.
- Las revisiones de operadora son append-only, RLS/FORCE RLS y mantienen la misma
  identificación/tipo/origen jurídico. Ni saldo cero ni cancelación borran historia.
- Primer hecho y selección/aprobación no pueden competir para fijar entidades distintas.
  Una solicitud pendiente impide comenzar operaciones propias accidentalmente.
- Contratos, préstamos, Caja, mayor, cuentas, documentos y demás obligaciones
  históricas impiden reasignar la operación a otra entidad. Contradicciones previas
  exigen revisión formal; no se reparan modificando acreedores o encabezados.
- Nombre de la misma entidad requiere evidencia y versión; representación requiere
  OWNER real/MFA y revisión de una persona ajena a la empresa y al solicitante.
  La aceptación176 nunca concede automáticamente el nuevo alcance global177.
- Revocar/vencer representación mantiene operadora y obligaciones; bloquea los nuevos
  compromisos que la requieren, conservando los mecanismos autorizados de devolución.
- Aprobar representación no habilita Ahorro ni sustituye declaración, fiscalidad,
  disponibilidad comercial, segregación, permisos o una licencia gubernamental.
- El emisor de operaciones nuevas es la operadora; los documentos y acreedores
  anteriores conservan sus snapshots originales. No trasladar fondos ni obligaciones.
- No crear otro libro, recalcular importes o asientos, ni debilitar conciliación,
  idempotencia, RLS o maker-checker para resolver identidad.
[Contrato propietario](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md).

## 3D — habilitación institucional sin autoatribución regulatoria

- OWNER declara responsabilidad; no genera firmas, licencias ni verificación oficial.
- Solo el OWNER real activo presenta/suspende; wildcard no suple identidad ni MFA.
- Declaración/evidencia son append-only, con tenant y snapshots; borrador no habilita.
- Ninguna declaración habilita tipos reservados ni elimina cupo, suscripción o RBAC.
- Prohibición explícita de plataforma prevalece incluso sobre devolución histórica.
- Apertura cooperativa exige MEMBER vigente en API y PostgreSQL.
- No presumir exención fiscal: evidencia específica más tratamiento soportado;
  sin retenciones implementadas no acreditar lo que las requiera. Devengos intactos.
- Suspender/vencer no altera cuentas ni saldos; excepción de devolución solo con
  autorización histórica legítima, saldo/titularidad/restricciones/efectivo y Caja.
- No extender esa excepción a transferencias o pagos desde cuentas sin autorización.

## Operación segura y recuperación (3C.2)

- Runtime no es propietario, superusuario, BYPASSRLS ni miembro de identidades
  administrativas/propietarias. La identidad de respaldo no pertenece al API.
- Cambiar ownership requiere mantenimiento y autorización explícita; no reasignar
  objetos globales ni cambiar credenciales para ocultar un conflicto de privilegios.
- Una señal de API200 no demuestra workers sanos ni conciliación completa.
- Señal privada no contiene datos personales/importes/credenciales; productor no
  repara ni ejecuta dinero. Señales antiguas, incompletas o ausentes fallan cerradas.
- Repetir la lectura del mismo snapshot no equivale a tres muestras de saturación.
- Backup DB+archivos coherente y roles preparados preceden la restauración; replay
  conserva la clave idempotente y la intención. No deducir ausencia de COMMIT de un
  timeout ni asumir rollback solo de código compatible con hechos financieros.
[Contrato3C.2](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATIONAL_READINESS_PHASE_3C2.md).

## Admisión de capacidad sin cambiar dinero

- Esperar admisión no retiene PoolClient ni inicia una transacción.
- El tenant procede del contexto interno del backend, nunca de cabeceras de carga.
- Cerrar HTTP no libera el permiso de un cliente todavía prestado ni cancela su
  transacción; solo es cancelable la espera anterior a la adquisición.
- Cola/límites por proceso no son durabilidad monetaria ni equidad distribuida.
- Un503 o una respuesta perdida no prueba ausencia de efecto financiero: conservar
  la clave idempotente/intención y comprobar/reintentar la misma orden.
- No retirar RLS, permisos, locks, validaciones ni controles para cumplir un SLO.
- Medir éxitos y rechazos por separado; terminar un benchmark no certifica capacidad.
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CAPACITY_PHASE_3C1.md).

## Cupo comercial de cuentas

Una cuenta PENDING_APPROVAL, ACTIVE o SUSPENDED consume una unidad del cupo tenant derivado de entitlements.limits.clients. Las aperturas se serializan y cuentan todas las sucursales; los clientes pueden tener varias cuentas y préstamos sin cuentas. CLOSED y REJECTED liberan capacidad, conservando historia. El cupo nunca bloquea operaciones legítimas de cuentas existentes ni sustituye los controles regulatorios.

[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_COMMERCIAL_CAPACITY.md).

## Onboarding Cloud

- El avance no otorga permisos, entitlements, cupos ni certificación operativa.
- El tenant viene de la sesión; progress nunca acepta tenant del cliente.
- El asistente utiliza la empresa existente y no crea sucursales/roles por avanzar.
- setup_completed_at/by conserva exclusivamente el significado de readiness.
- Omitir equipo/preferencias no modifica configuración financiera ni permisos.
- Empresas existentes con onboarding_state NULL no reciben un nuevo proceso obligatorio.
[Contrato](../backend/docs/onboarding/design.md).

## Financial Core protegido

**FINANCIAL CORE PROTECTED** es una regla semántica y documental: comportamiento,
contratos, datos e invariantes financieros certificados no se modifican sin
autorización explícita del usuario para un defecto o requisito concreto. Un
prompt genérico no autoriza cambios que alteren esa semántica. Los paths
compartidos son referencias para evaluar impacto, no bloqueos por sí mismos;
metadatos globales de schema pueden evolucionar con migrations legítimas no
financieras. Autorización y recertificación en
[la política canónica](FINANCIAL_CORE_PROTECTED_BASELINE.md); frontera en
[el inventario](FINANCIAL_CORE_SCOPE.json). No relajar pruebas P0 ni declarar
recertificado nuevamente el core hasta completar las regresiones exigidas.

## Numeraciones comerciales

- Configuración y reservas pertenecen al tenant de sesión y a un módulo permitido.
- No reescribir historia, UUIDs, contratos externos ni referencias fiscales/contables.
- Guardar formato no borra reservas ni autoriza duplicados por reinicio/cambio de patrón.
- Preview no reserva números. La reserva revierte con la transacción del alta.
- Ajustar el próximo ordinal solo afecta emisiones futuras del período indicado;
  un reintento del mismo ajuste no lo retrocede ni duplica auditoría.
- Los consecutivos de hasta18 dígitos viajan como texto exacto, sin Number.
- Contratos: hasta50 caracteres, mismo número en texto/snapshot/PDF/auditoría.
  No modifica numeración, PDF ni firmas anteriores ni la versión por préstamo.
- Una revisión antigua no sobrescribe otro formato; emisiones y cambios de formato
  se coordinan sin un cerrojo exclusivo adicional entre cobros de distintas sucursales.
- Solo las referencias comerciales de Loans/Contracts/Receipts/Employees/Payroll y las
  operaciones de caja CJ/EG (158) se integran; no se añaden secuencias de Mora ni se
  reconfiguran cálculos financieros.

## Cuentas de Clientes (160)

- Ninguna tabla de cuentas guarda saldo; desde 162 se deriva del subledger y
  desde 170 la API declara `CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS`
  (depósitos y retiros integrados, transferencias internas y pagos de préstamos
  desde cuentas, ambos sin Caja).
- Catálogos de clases y tipos solo cambian por migración; un producto nunca
  amplía su tipo; captación exige aprobación independiente de la apertura.
- La autorización legal la escribía `account_authorization_record_160`; desde161
  esa función queda retirada (lanza `ACCOUNT_AUTHORIZATION_UNSIGNED_RETIRED`) y sus
  filas sin firma son solo evidencia: nunca habilitan una clase.
- Quien solicita una apertura no la decide (incluido OWNER); quien prepara un
  perfil de cumplimiento no lo revisa. Ambas reglas también en la base.
- El número se asigna al activar, queda sellado y no se reutiliza; rechazo y
  rollback no consumen número. Cuentas, eventos, versiones, perfiles y
  autorizaciones no admiten DELETE/TRUNCATE.
- La purga de auditoría conserva eventos de cuentas y cumplimiento.

## Seguridad de Cuentas de Clientes (161)

- Para el origen firmado161 se exige documento Ed25519 de la plataforma,
  verificado por el backend en cada decisión con el almacén de claves públicas del
  release.3D añade por autorización expresa la declaración OWNER versionada como
  origen diferente; nunca presenta esa declaración como firma o licencia oficial.
  Una fila del origen firmado sin firma válida, alterada, revocada, de otra instalación,
  tenant o identidad legal, con secuencia no continua o vencida no habilita.
- La clave privada nunca está en el repositorio, frontend, paquetes, instalaciones
  ON_PREMISES, bases de clientes ni configuración distribuida. No hay secreto
  compartido para firmar. `REGULATORY_TRUST_FILE` solo en development/test.
- Solo el rol regulatorio dedicado importa autorizaciones
  (`account_authorization_import_161`); el runtime no tiene EXECUTE ni escritura
  sobre `account_signed_authorizations` ni la identidad de instalación. El rol
  regulatorio no es el runtime, no es superusuario ni BYPASSRLS y no comparte
  membresía con él.
- En el origen firmado, vigencia máxima13 meses; `legalValidUntil` anterior prevalece. Vencido,
  revocado o inválido no habilita operaciones nuevas; la historia se conserva.
- Coincidencia documental (empleado vinculado al usuario ↔ cliente, documento
  normalizado) o vínculo PENDING/CONFIRMED bloquea al usuario aprobar, rechazar,
  suspender, reactivar, restringir o cerrar cuentas de ese cliente y preparar o
  revisar su perfil de cumplimiento, en PostgreSQL y en el servicio. Sin excepción
  OWNER. Una declaración negativa no anula una coincidencia objetiva; solo otra
  persona descarta una coincidencia documental (DISMISSED) con motivo y auditoría.
- Quien aprueba o gestiona operaciones sensibles necesita una declaración de
  conflictos vigente; declaraciones, relaciones, revisiones y eventos de vínculo
  son append-only. Nadie resuelve un vínculo propio ni revisa su declaración.
- `GET /me/accounts` deriva la titularidad de vínculos CONFIRMED del usuario de
  sesión; nunca de parámetros del navegador. Sin capacidades administrativas ni
  operaciones monetarias.
- Límite: el administrador total del sistema operativo o de PostgreSQL en
  ON_PREMISES puede alterar código o datos; la firma lo hace evidente.

## Subledger de Cuentas de Clientes (162)

- El saldo de una cuenta nunca se guarda: contable = Σ créditos − Σ débitos de
  `customer_account_movements` confirmados; disponible = contable − retenido −
  mínimo del producto, sin recorte (puede ser negativo y se muestra).
- Un movimiento confirmado no se modifica, borra ni trunca (ni el dueño); una
  corrección es una compensación (`reversal_of`): mismo tipo, cuenta, importe y
  moneda, sentido opuesto, una sola por movimiento y nunca de otra compensación.
- Toda escritura de movimientos y retenciones bloquea la fila de la cuenta y la
  guarda de la base decide tipo habilitado, contabilidad, estado, restricción,
  conflicto de interés (sin excepción OWNER), secuencia y fondos. Sin sobregiro:
  un débito exige disponible suficiente; una compensación, contable no negativo.
- Ningún tipo monetario real está habilitado sin migración autorizada; todo tipo
  con `requires_accounting_event` exige un hecho contable de igual moneda e
  importe, y un hecho respalda a lo sumo un movimiento, salvo el par débito
  `TRANSFER_OUT`/crédito `TRANSFER_IN` de una misma transferencia o de su reverso
  (169: dos movimientos como máximo, cuentas y direcciones distintas, mismo
  origen). El catálogo de tipos solo admite RESERVED→ENABLED y el runtime no lo escribe.
- Una retención no cambia el contable; la administrativa la libera otra persona;
  una reserva operativa se consume una sola vez con su débito de igual importe o
  se libera. Retenciones e historia no se borran.
- Importes como texto decimal exacto entre base, API y pantalla; nunca `Number`.
- Una cuenta no se cierra con saldo ni con retenciones activas.
- No hay ruta HTTP que registre movimientos directamente (los estados de cuenta
  de 168 solo los leen); `postMovement`/
  `reserveFunds` solo se invocan dentro de la transacción de su operación de
  Caja/Contabilidad (163 depósito; 164 retiro y su reserva; 169 transferencia,
  su reverso y sus reservas; 170 pago de préstamo desde cuenta, su reserva y la
  compensación de su anulación; 171 el mismo cobro iniciado por un mandato; 173 la
  acreditación de un período de intereses y su reverso aprobado).

## Depósitos en efectivo a cuentas (163)

- Un depósito existe solo con todas sus piezas en la misma transacción: movimiento
  de Caja `CUSTOMER_ACCOUNT_DEPOSIT` con CJ y billetes (recibido − cambio =
  importe), hecho `CUSTOMER_ACCOUNT_DEPOSIT` POSTED con asiento de dos líneas
  (débito cuenta con rol `CASHIER_CASH_CONTROL`, crédito pasivo con rol
  `CUSTOMER_DEPOSITS_LIABILITY`), crédito `CASH_DEPOSIT`, depósito y comprobante.
  Ninguna pieza llega al COMMIT sin las demás. Nunca ingreso ni hecho UNMAPPED.
- Recibe el efectivo quien responde por la jornada (sin excepción OWNER); solo el
  titular vigente identificado deposita; conflicto de interés y declaración
  vigente se exigen también en la base.
- Depósitos y comprobantes son inmutables (sin UPDATE/DELETE/TRUNCATE, también
  para el dueño); la reimpresión devuelve el snapshot original.
- La clave idempotente identifica el depósito: mismo contenido devuelve el mismo
  resultado; otro contenido es 409. Ninguna pieza se duplica.
- Solo `CASH_DEPOSIT` (163), `CASH_WITHDRAWAL` (164), `TRANSFER_IN`/`TRANSFER_OUT`
  (169), `LOAN_PAYMENT`/`LOAN_PRINCIPAL_PAYMENT` (170) e `INTEREST_CREDIT` (173) están
  habilitados; las comisiones requieren su fase autorizada.
- Las restricciones protegidas ampliadas en 163 conservan sus nombres y todos sus
  valores previos; ningún préstamo, pago ni allocation referencia cuentas.

## Retiros en efectivo de cuentas (164)

- Un retiro entregado existe solo con todas sus piezas en la misma transacción:
  movimiento de Caja `CUSTOMER_ACCOUNT_WITHDRAWAL` (OUTFLOW) con EG de la serie
  global de egresos y billetes `OUT` que suman el importe sin dejar existencias
  negativas, hecho `CUSTOMER_ACCOUNT_WITHDRAWAL` POSTED con asiento de dos líneas
  (débito pasivo `CUSTOMER_DEPOSITS_LIABILITY`, crédito caja
  `CASHIER_CASH_CONTROL`), débito `CASH_WITHDRAWAL`, retiro y comprobante MOV.
  Nunca gasto ni hecho UNMAPPED.
- Un retiro ordinario nunca supera el disponible (contable − retenido − mínimo)
  bajo el bloqueo de la cuenta; una retención administrativa sigue protegiendo
  sus fondos. El saldo del navegador nunca es autoridad.
- El producto decide la aprobación: desde su umbral de doble control el retiro
  es una solicitud con reserva operativa; por debajo no se crea solicitud. Quien
  decide no solicitó ni entrega el efectivo (sin excepción OWNER), también en la
  base. Mientras la solicitud está pendiente no hay efectivo, EG, asiento ni
  débito. La reserva se consume una sola vez; rechazo, cancelación y
  vencimiento la liberan o vencen con evidencia. Un estado terminal no cambia.
- Entrega el efectivo quien responde por la jornada; solo el titular vigente
  identificado retira; conflicto, declaración vigente, autorización regulatoria
  vigente (fallo cerrado al vencer o revocarse) y topes del producto se exigen
  también en la base.
- Comprobantes de retiro inmutables; la serie MOV es común con los depósitos y
  un número no se repite entre ambos.
- Las restricciones protegidas ampliadas en 164 conservan sus nombres y todos sus
  valores previos; ningún préstamo, pago ni allocation referencia cuentas.

## Estados de cuenta (168)

- Un estado de cuenta se deriva del subledger por fecha operativa de la empresa:
  saldo inicial = contable al cierre del día anterior, final = contable al cierre
  del último día, e inicial + créditos − débitos = final. Nunca se guarda un saldo
  editable ni se reconstruye desde Caja; un reverso es su movimiento
  compensatorio y el original conserva su efecto, sin contarse dos veces.
- El período nunca termina después de hoy de la empresa; retenciones y
  disponible no se presentan como reconstruibles a una fecha pasada.
- Un estado emitido es inmutable (también para el dueño): la base recalcula sus
  cifras contra el subledger y exige que el snapshot declare las mismas. La
  reimpresión reconstruye el PDF de su plantilla y solo se entrega si su SHA-256
  coincide con el registrado; nunca se sobrescribe un documento emitido.
- Consultar y reimprimir exigen la misma autorización (`accounts.view` o vínculo
  CONFIRMED); emitir, `accounts.statements.issue` o el vínculo propio, más la
  llave comercial. Cuenta ajena, de otra sucursal o empresa responde 404.
- La identificación del titular se enmascara; la vista propia no expone notas de
  operadores, emisores ni identificadores contables.

## Transferencias internas entre cuentas (169)

- Una transferencia existe solo con todas sus piezas en la misma transacción: la
  operación, un hecho `CUSTOMER_ACCOUNT_TRANSFER` POSTED con asiento de exactamente
  dos líneas del pasivo `CUSTOMER_DEPOSITS_LIABILITY` (débito en la sucursal de
  origen, crédito en la de destino), el débito `TRANSFER_OUT` del origen y el
  crédito `TRANSFER_IN` del destino con ese mismo hecho, y su comprobante MOV.
  Nunca Caja, CJ, EG, REC, ingreso, gasto ni UNMAPPED; el pasivo total no cambia.
- Origen ≠ destino, misma empresa, sucursal (fase inicial) y moneda; ambos
  productos con transferencias habilitadas; dispone de los fondos el titular
  vigente identificado del origen. Sin sobregiro: el disponible (contable −
  retenido − mínimo) se decide bajo el bloqueo de la cuenta; topes del producto
  por operación y diario (este también en la base).
- Se bloquean ambas cuentas en orden de UUID ascendente; una clave idempotente
  identifica la transferencia y otro contenido con ella es 409.
- Desde el umbral del producto, la transferencia es una solicitud con reserva en
  el origen; la decide otra persona (sin excepción OWNER) y la aprobación la
  ejecuta consumiendo la reserva una vez. Rechazo, cancelación y vencimiento la
  liberan o vencen; mientras está pendiente no hay débito, crédito ni asiento.
- Un reverso compensa ambos movimientos (`reversal_of`) con el asiento inverso del
  hecho original, lo aprueba otra persona y consume la reserva del destino; hay a
  lo sumo uno vivo o ejecutado por transferencia. Si el destino ya no tiene los
  fondos (o no admite el débito) nace como incidencia `REVIEW_REQUIRED`, sin
  dinero ni sobregiro, y solo se cancela. El original nunca se modifica.
- Transferencias, reversos, su historia y comprobantes no admiten DELETE ni
  TRUNCATE (también el dueño); historia y comprobantes son de solo añadir. Un
  número MOV no se repite en ninguna de las tablas de comprobantes.
- El actor necesita declaración vigente y sin conflicto con ninguna de las dos
  cuentas; autorización regulatoria vigente de ambas clases y llave comercial.
  Ningún préstamo, pago ni allocation referencia cuentas o transferencias.

## Pagos de préstamos desde cuentas (170)

- Un solo motor de cobros: un pago desde cuenta es `registerPayment` de Préstamos
  con la cuenta como fuente de fondos, en la misma transacción. Reparto (mora →
  interés → cargos → capital), abono a capital, recibo REC, idempotencia del pago y
  contabilidad de componentes son los del cobro de siempre; Cuentas no reparte, no
  reprograma ni contabiliza por su cuenta.
- Un pago ejecutado existe solo con todas sus piezas: operación EXECUTED, pago
  CONFIRMED con método `CUSTOMER_ACCOUNT` y `cash_link_status = 'ACCOUNT_DEBIT'`
  (sin jornada, billetes, CJ ni EG), hecho `LOAN_PAYMENT_ACCOUNT` POSTED con control
  `CUSTOMER_DEPOSITS_LIABILITY` (nunca ingreso genérico ni UNMAPPED), débito
  `LOAN_PAYMENT`/`LOAN_PRINCIPAL_PAYMENT` con ese mismo hecho, comprobante MOV y
  auditoría; la base lo exige al COMMIT.
- La cuenta es del mismo cliente prestatario, ACTIVA, sin restricción de débitos y
  de la moneda del préstamo; su producto admite pagos de préstamos. El titular lo
  autoriza en persona: identidad verificada y una referencia de autorización que
  no se reutiliza en esa cuenta. Sin sobregiro bajo el bloqueo de la cuenta.
- Bloqueos: clave idempotente → préstamo → período contable → cuenta. Misma clave,
  misma operación; otro contenido, 409.
- Desde el umbral del producto es una solicitud con reserva; la aprueba otra
  persona (sin excepción OWNER) y la aprobación ejecuta el cobro consumiendo la
  reserva una vez; rechazo, cancelación y vencimiento la liberan o vencen.
- Anular el cobro (anulación canónica) revierte préstamo, contabilidad y cuenta en
  la misma transacción: crédito compensatorio con el hecho inverso y MOV de
  anulación. Nunca queda una de las partes sin la otra.
- Préstamos, cuotas, pagos, allocations y desembolsos no guardan cuentas; el
  vínculo vive solo en `customer_account_loan_payments`. Un préstamo se cobra como
  siempre sin el módulo, la licencia ni la autorización de Cuentas.
- Intención confirmada (cierre 2H): un cobro presencial desde cuenta solo se registra si
  la huella de la previsualización confirmada coincide con la que `registerPayment`
  recalcula con el préstamo y sus cuotas bloqueados (préstamo, modalidad, importe, fecha
  operativa, saldo con mora y reparto). Si no, 409 `PAYMENT_INTENT_STALE` sin escritura
  alguna; nunca se reaplica a otra cuota ni se reintenta solo. Una solicitud con aprobación
  lleva la huella en la suya y la aprobación la reproduce con el préstamo bloqueado.
  `POST /payments` la comprueba cuando viene; el débito automático no la usa. La huella la
  calcula el servidor; el navegador solo la devuelve.

## Débitos automáticos de cuotas desde cuentas (171)

- Un débito automático es una operación de 2F con origen `AUTO_DEBIT` que ejecuta
  el cobro canónico (`registerPayment`); nunca otro motor, reparto ni contabilidad.
  Solo cuotas exigibles (nunca abonos a capital); importe calculado por el motor de
  préstamos en cada intento, nunca guardado como verdad; todo o nada, sin
  sobregiro, sin superar el límite del mandato y sin cargos por fallar.
- Solo con un mandato ACTIVO y vigente del mismo cliente, préstamo, cuenta y
  moneda; la referencia documental del consentimiento es única por empresa y un
  préstamo tiene a lo sumo un mandato vivo. Cuenta, préstamo, límite y vigencia no
  se editan: un cambio es un mandato nuevo. Mandatos, ejecuciones e intentos no se
  borran; historia e intentos son de solo añadir.
- Quien registra un mandato no lo aprueba ni rechaza; quien lo registró o
  suspendió no lo reactiva cuando la empresa exige aprobación. Sin excepción OWNER,
  también en la base.
- Una obligación `(mandato, vencimiento)` existe una vez y se cobra a lo sumo una
  vez (índice único de la operación por ejecución); cada salida de un estado
  abierto es exactamente un intento más, hasta `max_attempts` (1–10). Un fallo
  nunca produce REC ni MOV; una ejecución revertida no se vuelve a cobrar sola.
- Orden de bloqueo: ejecución (`SKIP LOCKED`) → mandato (`FOR SHARE`) → préstamo →
  período contable → cuenta; todo se revalida bajo esos bloqueos.
- El origen automático lo registra siempre y solo el ejecutor técnico
  `account_autodebit_executor_171()` (usuario inactivo sin credencial utilizable,
  membresía inactiva y rol de sistema sin permisos, ocultos en Usuarios y Roles); el
  canal `AUTO_DEBIT` existe solo en un débito a cuenta. Nadie más lo suplanta.
- Sin configuración habilitada, llave comercial, autorización regulatoria vigente,
  producto con débitos automáticos o pasivo configurado no hay ejecuciones nuevas;
  la historia no se altera.
- El worker no escribe nada (ni la identidad del ejecutor) hasta confirmar en cada
  pasada, en `schema_migrations` y en la estructura, que 171 está aplicada; ante un
  schema anterior o una comprobación fallida o ambigua la pasada termina sin escribir.
  El preflight 171 exige el ID del ejecutor libre: nada puede crearlo antes.

## Excepciones de débitos automáticos —2026-11-03

- La bandeja de excepciones solo lee ejecuciones, intentos y alertas y añade
  observaciones a `audit_logs`; nunca cobra, reintenta, cambia ejecuciones,
  alertas o mandatos ni marca SUCCEEDED. Una cuota fallida se recupera con el
  cobro canónico de Pagos.
- Alcance igual que el resto de Cuentas: empresa y sucursal por RLS, cartera
  asignada, nombre y búsqueda por nombre del titular solo con `clients.view`.
  Lo mismo rige para mandatos y ejecuciones 171 (listados, detalle y respuestas).
- Observar exige `accounts.autodebit.manage`, declaración vigente y ninguna
  relación con el titular, sin excepción OWNER; es idempotente por clave.
- No se exponen SQLSTATE, mensajes ni detalles técnicos de PostgreSQL.

## Alertas operativas de débitos automáticos (172)

- Una alerta es un registro operativo sobre una ejecución de 171: nunca cobra,
  reintenta, confirma ni modifica saldos, cuotas, allocations, contabilidad, REC, MOV,
  mandatos ni ejecuciones. Reconocerla o atenderla solo cambia la alerta.
- A lo sumo una alerta por ejecución y tipo (`FAILED_DEFINITIVE`, `RETRIES_EXHAUSTED`,
  `TECHNICAL_REPEATED`, `OVERDUE_UNPROCESSED`); la base solo la acepta si la ejecución
  está realmente en esa situación y fija categoría, prioridad e intentos. Resultados
  esperados (cobro, nada que cobrar, mandato inactivo o vencido, préstamo cerrado, un
  reintento pendiente por fondos) no son incidentes.
- El barrido corre fuera de la transacción del cobro (al terminar la pasada del worker y
  en el monitor de alertas, otro ciclo del proceso), después de confirmar 172 en el
  ledger y la estructura; un fallo del barrido no deshace ni bloquea cobros.
- Lo atendido por una persona no se regenera. El sistema solo despeja avisos de una
  condición viva (técnico temprano, atraso) y solo reabre un atraso que él despejó.
- Toda versión de una alerta deja su evento en una historia de solo añadir; el runtime
  no borra alertas ni reescribe su historia. Identidad (ejecución, tipo, préstamo,
  cuenta, sucursal) inmutable.
- Reconocer o atender exige `accounts.autodebit.manage`, declaración vigente y ningún
  conflicto con el titular (sin excepción OWNER), también en la base; consultar,
  `accounts.view`, con sucursal (RLS restrictiva) y cartera asignada. El nombre del
  titular solo con `clients.view`; el aviso interno no lleva importes.
- Detectar el atraso exige un observador vivo: si cae el proceso entero, la caída la
  detecta solo una vigilancia externa.

## Coordinación de bloqueos de Cuentas — corrección 3A-01

- Una transferencia (también su reverso) toma la barrera transaccional exclusiva
  existente de `ACCOUNT_VOUCHER` antes de bloquear cuentas, siempre ordenadas por UUID.
- Un pago o abono a capital desde cuenta, manual o automático, conserva el préstamo
  primero: préstamo → período contable compartido → barrera MOV exclusiva → cuenta.
  No mover el préstamo después de la cuenta ni invertir este orden en workers.
- Efectivo e intereses conservan período → reserva MOV con barrera compartida → cuenta.
  El devengo sin acreditación no emite MOV; no necesita una numeración ficticia.
- La barrera coordina por tenant/módulo y dura la transacción; tomarla no asigna ni
  consume un número. Solicitudes, validaciones fallidas y `NOTHING_DUE` no reciben
  comprobantes anticipados. Asientos, movimientos, numeración y auditoría mantienen
  su COMMIT/ROLLBACK conjunto.
- Esperar un bloqueo compatible con este orden es normal; un timeout no demuestra
  un interbloqueo. No ocultar inversiones con reintentos parciales. Se preservan
  idempotencia y `PAYMENT_INTENT_STALE` al recalcular con el préstamo bloqueado.
- [Grafo, alcance y pruebas](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONCURRENCY_3A01.md).

## Intereses de ahorro de cuentas de clientes (173)

- Solo se remunera con condiciones aprobadas del producto (`account_product_interest_terms`):
  vigencia nunca anterior a hoy de la empresa ni a otra aprobada; quien solicita no decide (sin
  excepción OWNER, también en la base); inmutables tras decidirse. Tasa 0 ≤ tasa < 100; 0 % es
  válido. Remunerar exige un tipo con `accrues_interest`, clase regulatoria autorizada y la
  declaración fiscal con su respaldo; el sistema no calcula retenciones ni afirma un
  tratamiento fiscal.
- El cálculo es de la base: saldo contable al cierre de cada día local desde el subledger
  (retenciones administrativas restadas solo con `LEDGER_LESS_HOLDS`), estado al cierre,
  mínimo y tasa vigente; interés simple diario con base 365 o 360, bruto exacto y un único
  redondeo a centavos por tramo mensual. Nunca `Number`, nunca un saldo guardado ni el
  navegador; la guarda rechaza cualquier importe distinto del recalculado.
- Estimado, devengado y acreditado son distintos. El gasto se reconoce una vez al devengar
  (gasto / intereses por pagar); la acreditación solo liquida esa obligación contra el pasivo
  de depósitos con un movimiento `INTEREST_CREDIT` y su MOV (nunca CJ ni EG). Lo devengado no
  es disponible hasta acreditarse. La cuenta de intereses por pagar solo la mueven los hechos
  de intereses.
- Un tramo se devenga una vez y en orden (UNIQUE por inicio y contigüidad); una acreditación
  suma exactamente sus devengos y cada devengo pertenece a una sola acreditación. Ningún
  período se salta: el bloqueado queda pendiente con su motivo y detiene los siguientes de la
  cuenta. Una operación tardía no corrige lo devengado: la conciliación la informa.
- Los períodos regulares los registra solo el ejecutor técnico `account_interest_executor_173()`;
  la liquidación anticipada (hasta ayer, acreditada hoy) la hace una persona con permiso, y una
  cuenta no se cierra con interés pendiente.
- Orden de bloqueo: período contable → reserva MOV (solo con importe) → cuenta. El worker no
  escribe nada (ni la identidad del ejecutor) hasta confirmar 173 en `schema_migrations` y en
  la estructura.
- Un reverso lo pide una persona y lo aprueba otra (sin excepción OWNER): asientos inversos de la
  acreditación y de sus devengos y movimiento compensatorio `reversal_of`, en una transacción. Sin
  fondos suficientes nace `REVIEW_REQUIRED`, sin dinero ni saldo negativo. Un período revertido no
  se vuelve a acreditar solo. Devengos, acreditaciones, reversos y comprobantes no se borran; los
  comprobantes no se modifican.

## Identidad de cajeros y operaciones CJ/EG (158)

- Código de cajero (quién), código de caja física (dónde), operación CJ/EG (qué) y
  recibo REC son identificadores distintos; ninguno sustituye a otro.
- CJ y EG son dos series independientes por empresa, sin reinicio por cajero,
  sucursal, caja ni jornada. Se reservan con el motor común dentro de la
  transacción de la operación; un rollback no consume número y el replay
  idempotente no reserva otro.
- Los códigos históricos no se renombran, borran ni corrigen; los duplicados por
  cajero se conservan. `cash_sequence_legacy_codes` es append-only y fija el piso y
  la colisión de la serie; nunca se repuebla con números emitidos después de158.
- No existen dos fuentes de verdad: los contadores por cajero son evidencia y no
  numeran; la ruta antigua de secuencias responde410.
- El código de cajero es único por empresa (sin distinguir mayúsculas), editable
  solo con `cash.cashiers.manage`, motivo y auditoría; un recibo emitido conserva
  el código con el que se emitió y nunca se reconstruye desde valores actuales.
- La numeración CJ/EG no cambia importes, saldos, allocations, asientos, reversos,
  cierres ni reglas de desembolso.
- El formato CJ también debe cumplir el contrato existente del código de jornada:
  mayúsculas/números/guiones y mínimo4 caracteres. Se valida antes de guardar y al
  emitir; no se relaja el constraint SQL para acomodar un formato incompatible.
- El fallo demostrado en158 se corrige únicamente con159, sin editar158:
  las cinco columnas originales quedan selladas tras su asignación inicial.
  Pagos/movimientos solo se completan en su transacción de alta; entregas en la
  de confirmación; traspasos al despachar; la jornada cambia del provisional al
  definitivo al activar su fondo. Toda asignación requiere reserva fresca del
  tenant/tipo en esa transacción; mismo valor no consume ni cambia código.
- Los metadatos159 no se eligen desde el cliente. La guarda los sella; los NULL
  históricos no se rellenan. Una jornada abierta no recupera permiso de renumerar
  pasando por PENDING_FUNDING. No hay backfill ni renumeración de historia.
- Las guardas159 son invoker y conservan FORCE RLS. Protegen DML bajo runtime no
  dueño; no se afirma protección absoluta ante DDL del dueño/superusuario.
- El upgrade159 requiere maintenance y código/configuración/schema coherentes.
  No asumir rollback solo de código ni volver a habilitar contadores retirados.

## Referencia de recibos

- Default de recibos: `REC-AAAA-NNNNNN`; configuración comercial por tenant
  solo afecta emisiones futuras;
  documentos históricos y snapshots conservan su identificador.
- Una colisión de la serie solo reintenta el INSERT y conserva la transacción
  financiera externa; otros errores no se ocultan ni reintentan como numeración.
- La guarda compartida del día permanece en la transacción exterior a los
  savepoints de numeración, sin cerrojo exclusivo adicional por empresa.

## Multitenancy

- Una sola base de datos compartida por todas las empresas (multitenant en
  filas, no una base por empresa). Todo diseño parte de eso: cada tabla nueva
  con datos de empresa lleva `tenant_id`, claves y FK compuestas por tenant,
  RLS con `FORCE ROW LEVEL SECURITY` y política `tenant_isolation`, sin
  excepción. Proponer bases separadas exige decisión explícita del dueño.
- Migraciones y procesos corren con roles sin `BYPASSRLS`: un recorrido por
  empresas itera `organizations` y fija `app.tenant_id` antes de leer tablas
  con RLS; nunca asume que verá filas de otras empresas.
- Tenant viene de sesión/configuración backend, nunca de payload cliente.
- Datos tenant-owned usan tenant scope, RLS y `FORCE ROW LEVEL SECURITY`.
- No introducir `BYPASSRLS`, consultas cross-tenant ni fallback global.

## Dinero y préstamos

- Usar `numeric`/decimales; nunca float binario como autoridad financiera.
- Pago confirmado conserva allocations; suma asignada = pago.
- Waterfall: mora, interés, cargos, capital.
- Frecuencias: `WEEKLY`, `BIWEEKLY`, `MONTHLY`; mensual parte de fecha ya
  ajustada al último día válido.
- Fecha operativa/zonahoraria procede de empresa/backend.
- Corte diario (149, OCL-01/02 autorizados): un cierre CLOSED no se sobrescribe;
  close/reopen toman barrera exclusiva tenant/date antes de snapshot/transición.
  Las guardas de pagos/desembolsos y de movimiento físico comparten la barrera
  hasta COMMIT/ROLLBACK y revalidan CLOSED después de esperar. No eliminar esas
  guardas ni serializar arbitrariamente todos los pagos entre sí.
- Totales del día (OCL-03): siempre por moneda; collectedAmount es null cuando
  existen varias monedas y collectedAmounts conserva importes NUMERIC por
  código. No sumar DOP y USD ni introducir FX implícito.
- Alcance del corte diario (OCL-04 autorizado): identidad tenant/date, nunca
  branch/date. Close/reopen exigen permiso efectivo de acción y alcance
  empresarial resuelto por backend; lectura global no concede mutación.
  Consulta/historial exigen reconciliation.view y alcance empresarial para
  no divulgar snapshots a roles limitados. Toda la transacción diaria usa ALL
  después de autorizar, conservando tenant/RLS; snapshot y todos sus pendientes
  consolidan sucursales, independientemente de la selección visual. Otros
  queries conservan su scope. No reparar silenciosamente snapshots históricos.
- Void/reverso conserva original y registra compensación auditable.
- Mora, aging, saldo, capital, interés, cargos y contabilidad no se calculan
  como autoridad en frontend.

## Caja y contabilidad

- Custodia, caja, cajero, sucursal y jornada son conceptos independientes.
- Maker != checker para workflows que requieren doble control; permiso no
  permite autoaprobar propia operación.
- Quien crea un cliente, préstamo o workout no lo revisa; solo OWNER queda
  exento. Quien hizo un cambio material en las condiciones de un
  préstamo dentro del ciclo de aprobación vigente no aprueba esas
  condiciones (403 `LOAN_EDITOR_REVIEW_FORBIDDEN`); misma excepción OWNER.
  La evidencia es `loan_term_edits` (148), escrita en la transacción de la
  edición y de solo añadir, nunca la bitácora purgable. Sin constancia de
  alguna revisión no se aprueba salvo OWNER; nunca se infiere «nadie editó».
- El reverso de un asiento manual lo pide una persona y lo aprueba otra
  (también para OWNER y roles combinados); pedirlo no tiene efecto contable y
  aprobarlo ejecuta el reverso canónico en la misma transacción. Una
  solicitud pendiente y un reverso aprobado por asiento. Los reversos que
  genera el sistema no pasan por esta aprobación. `ownerAutoApproveLoans` solo hace nacer aprobado el préstamo del
  propietario con una aprobación exigida; no extiende la excepción a otros roles.
- Revertir un desembolso exige `financial.disbursements.reverse` (desembolsar
  no lo concede), motivo y reautenticación con la verificación de MFA para
  acciones sensibles. Una credencial rechazada no cierra la sesión principal.
- Solo una función operativa efectiva: `GENERAL`, `CASHIER`, `CASH_OFFICER`,
  `BUSINESS_OFFICER`. No coexistencia incompatible ni solapamiento de vigencias.
- No cambiar invariantes contables sin defecto reproducible y pruebas reales.
- Plan de cuentas: una raíz por clase (1 a 5); una subcuenta es de la clase de
  su padre y el padre siempre es agrupador; solo hojas posteables reciben
  líneas, roles y mapeos. Una cuenta con asientos o configuración no se borra
  ni cambia código, clase, naturaleza ni posteo; una del sistema tampoco cambia
  de estructura. La naturaleza no se deduce de la clase. Plantillas publicadas
  inmutables. Perfil y edición fijos al inicializar; moneda base y zona horaria
  fijas desde el primer asiento.
- Diario (139): solo asientos POSTED/REVERSED, cada uno con débitos = créditos
  > 0 y cada línea con un solo lado positivo; POSTED no se edita ni se borra,
  se corrige con un reverso enlazado. Un borrador no entra al diario. Quien
  prepara un asiento manual no lo asienta. Un saldo de apertura es partida
  doble sobre cuentas de balance. SOFT_CLOSED solo admite asientos manuales y
  de apertura; CLOSED, ninguno.
- Cartera (140): el capital es siempre cartera (nunca ingreso ni gasto); lo
  reconocido por cobrar, la provisión, las comisiones diferidas y lo
  capitalizado por realizar de un préstamo nunca son negativos y se derivan de
  sus hechos, no de un saldo guardado. Cada ajuste parte de la posición real y
  mueve exactamente su importe. Un préstamo castigado no devenga ni se
  provisiona. Ninguna regla regulatoria de días se impone por defecto.
- Operaciones (141): transferencia Caja → Banco debita Banco y acredita Caja;
  el sentido inverso invierte ambos lados. Un gasto pendiente acredita la
  cuenta por pagar y su pago posterior la debita; un gasto pagado acredita
  Caja o Banco. Impuestos y retenciones tienen líneas propias. Cada pago y
  conciliación usa un origen único; las coincidencias son corregibles solo
  mientras está abierta. El cierre bancario exige saldo igual al mayor y
  todas sus líneas conciliadas hasta la fecha del extracto.
- Reportes (143): todo estado financiero sale de líneas de asientos POSTING
  (POSTED y sus reversos) y no guarda saldos. La presentación es un mapeo
  cuenta o grupo → línea (la subcuenta hereda el del antecesor más cercano),
  nunca un código fijo; la sección es la clase de la cuenta, así una
  contracuenta resta dentro de su clase. Sin filtro parcial: activo = pasivo +
  patrimonio (incluidos resultados sin cerrar) y el resultado presentado es el
  del mayor. El flujo de efectivo iguala la variación del efectivo; lo que
  ninguna regla clasifica se muestra sin clasificar, no se supone. Dinero en
  centavos exactos; el redondeo de escala es solo de presentación.
- Cierre y adopción (144): un ejercicio cerrado no admite hechos ni asientos
  (salvo el reverso de su propio cierre) y sus períodos no se reabren, salvo el
  del último día; reabrir un período cerrado exige permiso propio, motivo y
  auditoría. El cierre anual lleva ingresos y gastos a resultado del ejercicio
  por sucursal y el traslado a resultados acumulados va al ejercicio siguiente;
  el estado de resultados no lo cuenta. La adopción nunca inventa historia:
  apertura a una fecha de corte con lo derivado del subledger, lo declarado con
  evidencia y la diferencia en patrimonio (nunca ingreso ni cuentas
  controladas), o reconstrucción solo desde hechos canónicos completos; siempre
  quien prepara no aprueba. Un hecho sin asiento sustituido por la apertura
  cuenta como cubierto y su operación no se anula después. Soportes de asiento
  y corridas de conciliación son de solo añadir. Los registros contables y sus
  soportes se conservan al menos 10 años: ninguna operación normal los borra y
  el plazo solo se amplía.
- Fiscal (142): la fiscalidad es una capa separada; nunca escribe en el mayor
  ni convierte una cuenta en un formato o una línea del IR-2 (siempre mapeo).
  606/607/608/609 salen de comprobantes fiscales ligados a su hecho y a su
  asiento, no de saldos. El comprobante de un cobro suma exactamente lo que el
  cobro aplicó fuera del capital; el de un gasto, su base, ITBIS y retenciones.
  Solo el interés puro tiene tratamiento fiscal por defecto (exento de ITBIS);
  mora y cargos exigen regla propia. Un comprobante no se edita: se anula (608)
  o se modifica con nota. Un NCF sale una sola vez de una secuencia autorizada.
  Un período presentado no admite comprobantes nuevos ni ajustes. El perfil del
  IR-2 (A1/B1 o A2/B2) lo elige la empresa.

- Reportes: un total monetario nunca suma monedas distintas (sin FX canónico):
  con varias monedas se informa por moneda del resultado completo. Vencido,
  aging, proyección y capital pendiente solo cuentan préstamos vivos
  (`LIVE_LOAN_STATUSES`): el origen de una reestructuración conserva cuotas
  activas pero su deuda vive en el préstamo resultante.
- Mayor paginado (H15-01, Audit15.1): la página limita filas, nunca reinicia
  su saldo acumulado. Apertura y acumulado pertenecen al mismo universo
  autorizado, moneda y snapshot SQL; orden por fecha operativa, número de
  asiento y UUID de línea. Mantener débitos menos créditos y las dimensiones
  existentes. No escribir asientos/saldos ni cargar el libro completo en Node
  para producir una página. [Contrato y pruebas](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#w-audit-151--remediation-report).
- El saldo de un préstamo en reportes es el de Loans (`loanBalanceSql`) solo
  con dinero fuera (DISBURSED, ACTIVE, PAID, DEFAULTED); en otro estado es 0.
  Total pactado y monto del préstamo no son saldo (REP-08).
- La auditoría de un hecho con importe registra su moneda (`currency`), y la
  bitácora presenta esos importes en la moneda del evento; la de la empresa
  solo queda para eventos históricos que no la registraron (REV-01).
- La moneda de una fila de reporte sale de su hecho financiero; nunca se
  rellena con DOP ni con la moneda de la empresa. Sin hecho (cliente sin
  préstamos, cobrador sin actividad), moneda e importes van nulos y no entran
  en totales; los conteos siguen en 0 (REP-09, REP-07.1).
- Un filtro de fecha local sobre un timestamptz usa el día de
  `organizations.timezone` (inicio inclusivo, fin exclusivo del día siguiente);
  nunca la zona de la sesión de PostgreSQL (REP-10).
- Movimientos de caja (REP-06): el reporte es histórico. Un reverso o una
  anulación no borran el efecto del original en su fecha; entran como evento
  compensatorio en la fecha en que Caja los registró. Nunca se derivan de nuevo
  los reversos que ya tienen fila propia (sin doble ajuste).
- Todo CSV escribe sus textos con el `csvCell` canónico de exportaciones
  (neutraliza `=`, `+`, `-`, `@`, TAB y CR iniciales); las cifras se escriben
  como cifras (`csvReportCell`). No crear formateadores CSV locales (la
  exportación contable también los usa desde 2026-10-07).
- Exportaciones (2026-10-08): un archivo que sale de la aplicación no lleva
  datos personales completos sin `sensitive.export`. Cualquier exportador
  (catálogo CSV, reportes XLSX/PDF, cartera) enmascara con `maskSensitive`
  las columnas marcadas `sensitive`. Un reporte de clientes solo incluye
  archivados o anonimizados con la regla de la ficha
  (`canReadArchivedClients`).
- Un reporte o dato que identifica clientes individuales exige
  `reports.view` y `clients.view` (política 12.1): el directorio de
  clientes, el ranking de morosos, la lista de clientes de los filtros y el
  filtro por cliente. Lo agregado sigue con `reports.view`. La lista de
  clientes aplica la regla de archivados y la cartera asignada.
  `sensitive.export` no sustituye a `clients.view` ni viceversa.
- La entrega de la nómina de un período se audita antes de enviarla y falla
  cerrada. El evento dice que se entregó, no que llegó completa, y no guarda
  importes, nombres ni contenido.
- Nómina (bonos puntuales): un ingreso manual vinculado a concepto se valida en
  backend contra el tenant, tipo `EARNING`, cálculo `MANUAL` y empleado dentro
  del alcance del período. Cada deducción puede declarar su propia lista de
  códigos de ingreso; `NULL` preserva la base previa y una lista vacía es base
  cero. No se infiere tratamiento legal de bonos. La base efectivamente usada
  se conserva en el detalle calculado para poder explicar la retención.
- Toda fila monetaria exportada lleva su moneda, y el importe de un hecho
  (desembolso) es el del hecho, no el estado actual del préstamo.
- El archivo de un reporte o libro es el resultado filtrado completo, nunca
  la página de la pantalla. Si hay tope, el archivo lo dice.
- Los textos XLSX van como cadena (`inlineStr`, nunca fórmula) y sin
  caracteres que XML 1.0 no admite. No existe importación tabular: crear una
  exige contrato propio y las autoridades financieras existentes, nunca
  escritura directa en tablas.

## Identidad y auditoría

- `PERSON`/`CEDULA`; `COMPANY`/`RNC`.
- La auditoría se escribe con `audit()` en la transacción del caso de uso,
  con el actor de la sesión autenticada; nunca secretos, credenciales ni
  datasets. Un cambio de privilegios registra lo concedido y lo retirado.
- `audit_logs` es de solo añadir para el rol runtime (147): sin UPDATE,
  DELETE ni TRUNCATE. Solo `audit_purge_expired_147` (retención aprobada de 24
  meses, nunca auditoría contable/fiscal/castigos) y `audit_erase_client_147`
  (solo con lápida del cliente) borran eventos. La ventana de consulta es el
  período conservado.
- Una tabla que solo tiene RLS de empresa, como los hallazgos de
  conciliación, aplica en el servicio el alcance del usuario:
  - las sucursales autorizadas (`allowedBranchIds`), y un filtro de sucursal
    pasa por `assertAuthorizedBranch`;
  - la cartera asignada (`assignedPortfolioOnly`).
  Se aplica igual al listar, contar, revisar por ID y exportar. Fuera del
  alcance, el recurso responde 404. Combinar roles nunca relaja una
  restricción de identidad (SoD).
- `audit.view` no amplía la cartera: con alcance de cartera asignada, los
  eventos ligados por estructura a préstamos, clientes o cobros solo se ven si
  son de su cartera; filas, conteos, resumen y opciones con el mismo alcance.
- Notificaciones (2026-10-08):
  - Nacen de `audit()` en la transacción del hecho: sin COMMIT no hay aviso.
  - Un aviso sobre un préstamo, cobro, cliente o alerta solo llega a quien,
    al entregarlo, tiene el permiso del recurso, ve su sucursal y, con cartera
    asignada, es su gestor. Abrirlo vuelve a validar.
  - Un aviso guarda y devuelve solo la metadata de
    `NOTIFICATION_METADATA_KEYS`, nunca la metadata técnica de la auditoría
    (ubicación, idempotencia, dispositivo, caja, permisos).
  - Cada evento del outbox se procesa en su propio savepoint.
  - Un recordatorio se revalida contra la autoridad de su dominio justo antes
    de entregarse. Si ya no aplica, se cierra PROCESSED con una nota, sin
    entregarse.
  - La bandeja oculta el contenido de un aviso operativo cuando quien lo lee
    ya no puede ver el recurso. No se borra y no cambia el contador; los
    avisos de la propia cuenta no se ocultan.
  - Ningún correo se envía dentro de la transacción de la operación. La
    intención va al outbox en la transacción y el worker la envía después
    del COMMIT, al menos una vez.
  - La retención nunca purga eventos pendientes, en proceso o reintentables,
    ni recordatorios cuya clave podría recrearse.
  - La retención clasifica cada fila vencida en una sola categoría con la
    misma expresión para simular y borrar, y nunca borra avisos de la
    bandeja (13.2).
  - Desde la 150 (13.3), purgar un evento con avisos los deja con
    `outbox_id` nulo (ON DELETE SET NULL). El aviso conserva su contenido, y
    nulo no concede acceso: lo deciden el destinatario y el recurso vigente.
    Con una clave RESTRICT, la retención no intenta borrar esos eventos.
  - La poda de la bandeja (100 por persona) nunca borra un aviso con una
    entrega push PENDING, PROCESSING o FAILED con intentos por delante. Ese
    aviso puede dejar la bandeja por encima del límite; se informa como
    desborde (13.3). La única autoridad de la poda es
    `prune_notifications_075` (151): SECURITY INVOKER, `search_path` fijo y
    sin EXECUTE para PUBLIC.
  - Una entrega push vence a los `NOTIFICATION_PUSH_TTL_DAYS` desde su
    creación, contados con la hora de la base (13.4):
    - pasa a SKIPPED con `DELIVERY_EXPIRED`, sin inventar intentos ni envío;
    - nunca se toca una entrega PROCESSING ni una SENT;
    - una entrega terminal no vuelve a recuperable;
    - el push es siempre complementario de la bandeja.
  - Un recordatorio del planificador se protege mientras la fecha de su
    clave sea igual o posterior a hoy (zona de la empresa) −
    `NOTIFICATION_REMINDER_DEDUP_DAYS` − 1, y el planificador nunca mira más
    atrás que ese horizonte. Subir el horizonte después de haber borrado
    exige esperar la diferencia antes de subir la búsqueda hacia atrás (13.2).
- No reescribir snapshots, documentos, recibos, contratos ni auditoría para
  reflejar estado actual.
- Idempotencia protege comandos repetibles; auditoría registra decisiones.
- Los códigos nuevos de empleado se asignan en backend por empresa/año de
  registro y dentro de la transacción del alta. Inactivos y bajas conservan
  su código; no se renumeran expedientes ni snapshots históricos.
- El número comercial de un préstamo nuevo (`PRE-AAAA-NNNNNN`) se asigna en
  backend por empresa y año de `organizations.timezone`, dentro de la
  transacción del alta y justo antes del INSERT (candado consultivo + UNIQUE
  `(tenant_id, loan_number)`), leyendo la serie de toda la empresa aunque
  quien crea opere en una sucursal. Nunca reemplaza al UUID ni participa en
  relaciones; no se renumeran préstamos históricos ni documentos emitidos; una
  transferencia de sucursal no lo cambia. Es predecible: nunca autoriza.

## Suscripción AlgoBack

- Módulos, cupos y escritura consumen `EffectiveEntitlements` del resolver
  canónico backend. El catálogo de venta y textos `features` no autorizan.
- Features incluidas y permiso de escritura son distintos: consultas conservan
  su regla actual; mutaciones exigen vigencia, inclusión, RBAC y reglas propias.
- Solo `null` significa ilimitado. Proyección/código incompatible, cupo ausente
  o inválido fallan cerrados. Conteos autoritativos ocurren después del lock de
  suscripción, dentro de la transacción de alta/reactivación.
- Frontend consume la proyección del backend y el contrato técnico generado;
  nunca autoriza por precio cero/positivo, fecha local o nombre comercial.

- PAN, CVC y vencimiento de tarjeta viajan del navegador a AlgoBack; nunca al
  backend, logs ni almacenamiento de AlgoCrédito.
- `sp_` vive solo en memoria. La sesión `elegir_tarjeta` consulta métodos
  activos desde el navegador automáticamente para la UX. La selección requiere
  verificación explícita en la lista y coincidencia por ID con aptitud fresca
  del backend; ni una lista no vacía ni predeterminada bastan. Antes de crear o cambiar una suscripción, el
  backend consulta con firma `GET /api/w/clientes/:tenant_id/metodo-pago` y
  solo sigue si `apta_para_cobro` es verdadero. No persiste esa respuesta ni
  acepta un flag del navegador como autoridad. La comprobación y creación son
  dos llamadas separadas, no atómicas.
- El GET de métodos del navegador solo devuelve tarjetas activas y no informa
  vencimiento ni recencia. La consulta S2S identifica la tarjeta que AlgoBack
  cobraría (predeterminada o activa más reciente) y si está vencida.
- Métodos del tenant y `tarjeta_recurrente` de suscripción son datos distintos;
  para esta última manda el GET remoto de la suscripción.
- #21 actual no prueba verificación server-side; #4 solo entrega una máscara
  de la tarjeta recurrente. No afirmar verificación, bloqueo por ID o
  sustitución de esa vinculación sin contrato y evidencia suficientes.
- Un comando activar/suspender/cancelar mantiene su marca pendiente hasta que
  el GET remoto confirma el estado correspondiente; una respuesta antigua no
  desbloquea otro comando. Cancelación admite pendiente de corte o final.
- Un vínculo PENDING sin ID remoto ni operación de alta no elimina una prueba
  vigente cuando falla el precheck de tarjeta. Un alta intentada/incierta o un
  ID remoto requieren entitlement confirmado: nunca se convierten en trial.
- Mensajes externos con PAN/CVC/CVV, tokens `sp_` o credenciales se descartan
  antes de presentarse al cliente; no se usan como mensajes de diagnóstico.
- La eliminación de tarjeta solo se permite desde navegador con una sesión
  nueva `eliminar_tarjeta` y el DELETE contractual. Nunca simularla localmente;
  AlgoBack aplica las restricciones.
- Primer cargo inmediato solo con suscripción activa, tarjeta recurrente,
  fecha automática futura y ningún cargo aprobado o pendiente previo.
  Reintento de misma operación conserva Idempotency-Key; no se envían montos.
- `INTERNAL_FULL` requiere suscripción AlgoBack confirmada; nunca se concede
  por flags, UI, precio cero aislado o alta local. Catálogo público,
  recomendaciones y comandos comerciales lo excluyen server-side.
- Su precio es cero, límites ilimitados y seis módulos incluidos. Permisos,
  RLS, maker-checker y reglas financieras siguen aplicándose normalmente.
- Vinculación inicial requiere API interna M2M firmada, tenant remoto verificado,
  motivo, actor y auditoría transaccional. Asignación/revocación remota y su
  autorización pertenecen a AlgoBack; la reconciliación reemplaza el entitlement.

## Deployment operacional

- Una respuesta pública no concatena políticas contradictorias de Nginx y
  backend. Nginx posee políticas comunes; CSP API procede de su documento
  backend, sin heredar CSP frontend. API/interno no usan gzip.
- Readiness exige HTTP 2xx y JSON objeto con `status:"ok"`; update exige además
  systemd activo. No registrar SUCCESS antes de health válido.
- No sellar restauración probada sin restore real exitoso; evidencia de fixture
  aislada no modifica ni certifica el estado de respaldo de producción.
- Rollback sólo activa aplicación compatible; nunca revierte schema ni oculta
  fallos históricos. Validación local no sustituye servicios Debian reales.

## Migraciones

- Regla permanente del propietario (2026-10-31): todo baseline o upgrade creado
  y probado satisfactoriamente en desarrollo local queda **INMUTABLE**, aun sin
  publicación, commit o despliegue. Abarca SQL, preflight, verify, artefactos,
  manifiestos, checksums y todos los componentes de esa versión; principal y
  Admin conservan historiales independientes. La protección anterior de una
  versión lista para aplicar sigue vigente.
- Cualquier corrección posterior usa el siguiente upgrade secuencial de la base
  afectada. No reescribir historia, recalcular huellas para encubrir cambios,
  rebaselinear retroactivamente ni reiniciar registros. Los manifiestos y
  catálogos acumulativos pueden incorporar la versión siguiente, sin cambiar
  entradas ni huellas ya probadas; un manifiesto emitido de release no se edita.
- Antes de editar, comprobar evidencia local y estado compartido; sin evidencia
  suficiente no dar por editable una versión existente. Aplicar el
  [control obligatorio](DATABASE_HISTORY_IMMUTABILITY.md), incluyendo instalación
  limpia, actualización, integridad e idempotencia en PostgreSQL desechable.
- Los agentes trabajan exclusivamente en local: no ejecutan migraciones ni
  realizan cambios en producción.

- Nunca editar migration publicada. Crear siguiente migration.
- Una versión de schema (`algocredito_upgrade_NNN_*.sql`, su preflight y su
  verify) es inmutable desde que se crea y queda lista para aplicar, aunque
  aún no se haya publicado. Ningún cambio posterior edita una versión
  existente (ni la 144 ni la 100): todo ajuste, corrección o retirada va en la
  siguiente versión de schema, aplicada en el próximo upgrade.
- Antes de constraint sobre datos existentes: preflight no mutante.
- Cada cambio schema: migration, verify, baseline/manifest/checksum,
  `EXPECTED_SCHEMA_VERSION`, fresh install y matriz proporcional.
- Baseline vigente no contiene datos operativos; se genera desde historia
  canónica, no DB de desarrollo.
- SHA-256 binario, `schemaSha256` reproducible y checksum de la fila
  `baseline_vNNN` coinciden con el mismo artefacto distribuido.
- Antes de ejecutar upgrades, archivos numerados desde 002 hasta versión
  objetivo deben ser únicos y continuos. Una base con objetos sin ledger solo
  se adopta si coincide con la firma canónica de v1; no se inventa huella de
  la v1 ni del SQL anterior a 082.


## Core P0-1 — garantías verificadas (2026-10-04)

- Cada emisión de capital/interés flat se acota a su remanente en centavos;
  no se crea deuda adicional al redondear períodos largos.
- Lo cobrado en mora no amortiza calendario. El cierre exige calendario y
  mora exigible cubiertos, no solo importe recibido acumulado.
- Abono a capital y cambio de tasa conservan cargos impagos; el primero
  conserva método flat/francés. Payoff no implica condonación de cargos.
- Un origen con términos/saldo distintos a su solicitud no se sustituye con
  una aprobación vieja. Se reevalúa con una sentencia posterior al lock.
- Snapshot de reverso no sobrescribe operaciones financieras posteriores.
  Original, componentes, recibo y compensaciones permanecen trazables.
- Cierre no ofrece mora exigible/diaria nueva ni permite condonaciones nuevas.
  Lo cobrado/condonado previamente permanece visible como historia.
- Alcance de cartera también aplica a cambiar/consultar tasas y aplicar
  workouts. Ocultar acciones en Angular no concede ni niega autorización.

- Una clave idempotente de desembolso solo replica la misma operación: mismo
  actor, método, motivo, caja nombrada y billetes, comparados contra los hechos
  persistidos. Cualquier diferencia responde 409 `IDEMPOTENCY_CONFLICT` sin
  efectos; un reverso no habilita reutilizar la clave (DIS-01, 2026-10-07).

No añade schema ni repara datos reales no inspeccionados. Evidencia y límites:
[P0-1](../backend/docs/LOAN_CORE_P0_AUDIT.md).


## Refuerzo Cobros / Caja P0-2 — schema 145

- Pago, allocations, recibo, inventario aplicable, evento contable y auditoría
  son atómicos; un mapeo ausente conserva el estado explícito UNMAPPED y sus
  bloqueadores, sin fingir asiento. No se duplica el cobro en cash_movements.
- El método desactivado no desaparece del histórico monetario confirmado.
- Una clave de replay no acepta un comando monetario distinto; permisos,
  tenant y sucursal se comprueban antes de devolver el hecho anterior.
- El reverso genérico de un ingreso y el void de un cobro no crea inventario físico negativo.
- Un reverso posterior al cierre conserva su ajuste y el snapshot original;
  el reporte no cuenta dos veces el pago anulado y su ajuste.

Las correcciones no modifican estados, waterfall ni dependencias financieras
P0-1. Evidencia real: [P0-2](../backend/docs/cash/CASH_P0_2_AUDIT.md).

## Libros contables — P0-3 (2026-10-04)

- No sumar monedas distintas en opening balance/running balance ni totales
  del Diario/Mayor. Moneda efectiva se resuelve backend y viaja en respuesta;
  el frontend solo la presenta. No hay FX implícito.
- Exportación con total único y rango multimoneda sin filtro debe fallar
  antes de insertar el lote o marcar asientos exportados.
- Replay manual con distinta cabecera/líneas/dimensiones/actor no puede
  afirmar éxito: 409. Comparación monetaria normalizada, serializada con
  edición/posting, sin escribir un segundo documento o auditoría.
- Runtime contable conserva NOBYPASSRLS/no ownership/no DDL; migrator es dueño.
  No es miembro del rol dueño, incluso con NOINHERIT (puede permitir SET ROLE).
  La función SECURITY DEFINER que resuelve períodos
  necesita SELECT/INSERT/UPDATE en su dueño: FOR SHARE requiere UPDATE para
  bloquear la fila, sin modificarla. Ese derecho no se concede al runtime.
  El reconciliador canónico rechaza identidad/ownership/herencia incompatibles
  antes de aplicar ACL; no reasigna ownership automáticamente.
  Incluye SUPERUSER/BYPASSRLS/CREATEDB/CREATEROLE, membresía en roles elevados
  y ownership/membresía del dueño de base, esquema, relaciones, tipos y funciones
  de aplicación; NOINHERIT por sí solo no impide SET ROLE.
  Backup oficial usa BYPASSRLS existente para leer todos los tenants con
  permisos solo lectura, no para ejecutar negocio ni saltar autorización.

Estas reglas complementan las existentes de partida doble, origen real,
inmutabilidad, compensación y períodos; no las reemplazan.

El Mayor obtiene apertura, líneas y saldos corridos en una sola consulta
(snapshot de sentencia), también con rango vacío; un posting retroactivo
concurrente se observa completo en la siguiente consulta, no mezclado.

## Continuidad del cobro — P0-4 (2026-10-04)

- Todo cobro nuevo debe persistir allocations cuya suma de amount y de
  componentes sea igual al importe cobrado. Se valida en backend dentro de
  la transacción antes de accounting/receipt; diferencia aborta con409
  PAYMENT_ALLOCATION_MISMATCH. Nunca aceptar un pago sin reparto persistido.
- Un abono parcial PRINCIPAL usa allocation de capital con installment NULL,
  ya soportado por el modelo. No asignarlo a una cuota que será sustituida,
  inventar una cuota ni omitir el abono de la reconciliación de cartera.
- Cierre físico con CASH declarado0 puede tener denominationLines vacías;
  siguen validándose inventario esperado, diferencias y snapshot. Para monto
  no cero toda gaveta exige denominaciones, incluso OWNER sin cajero asignado.
- Saldo nominal no prueba inventario de billetes. La incompatibilidad actual
  CASH sin recibido se rechaza antes del payment en toda jornada física;
  con recibido/cambio real registra inventario del responsable persistido.
  Nunca sumar nominal al físico ni relajar SQL de cierre para obtener un PASS.

No se backfilleó historia productiva ni se cambió schema145. Las reglas
previas de imputación, locks, idempotencia y compensación siguen vigentes.

## Custodia física de la jornada — P0-4.1 (2026-10-04)

El responsable inmutable de la sesión custodia su gaveta. Ser OWNER habilita
operaciones, no reemplaza billetes reales. El nombramiento de cajero es otro
contrato (entregas, secuencias y vigencias), no decide si existe inventario.
Toda operación física nueva exige líneas reales, suma exacta y disponibilidad
de las salidas, dentro de la misma transacción/lock; cierre declarado compara
conteo por denominación y no acredita inventario. Conteo0 admite líneas vacías.
Reverso de pago compensa exclusivamente líneas originales disponibles, aun
tras cierre operativo, conservando snapshot y ajuste de cierre existentes.

Historia nominal sigue discrepando contra el control contable y bloquea
cierre; no auto-regularizar. No cambia Accounting, TRANSFER/BANK ni CASH
directo del contrato existente con módulo físico apagado. Schema145 intacto.
[ADR-015](../backend/docs/cash/adr/ADR-015-custodia-fisica-de-la-jornada.md).

## Passkeys / WebAuthn — identidad y autenticación (2026-10-05)

- Firma, challenge, RP/origin y UV se verifican backend mediante biblioteca;
  presencia sin UV no satisface MFA. RP/origins proceden de configuración
  confiable, nunca de headers. Passkey+UV válida entra por las sesiones DPoP
  existentes; selección inicial de empresa no pide password/TOTP adicional.
- El propietario se resuelve por credential/userHandle, nunca por user/role
  enviado por navegador. Identidad global no concede memberships ni omite
  tenant/scope/horario/RBAC existentes.
- Ceremonies de un uso, TTL300 segundos y binding DPoP; gestión ligada también
  a sesión/usuario/auth_version. La prueba verificada se consume atómicamente
  antes de emitir sesión, revalidando vigencia/credencial/auth_version.
- Primera passkey requiere password+TOTP reciente y verificable; password-only,
  recovery y una fecha MFA sin procedencia no bastan. Gestión exige recent-auth
  de300 segundos; máximo4 activas por usuario, serializado al persistir.
- Contador synced puede no crecer sin permitir omitir firma/UV/RP/origin.
  BE permanece estable, BS se actualiza, anomalías se auditan. No inferir
  proveedor, biometría almacenada ni certificación de hardware.
- Revocación no borra credenciales/historia; exige método seguro restante e
  invalida sesiones y pruebas por auth_version global. No crear email-only
  recovery ni bypass de RLS. Nuevas tablas de identidad global no alteran
  RLS/FORCE RLS de entidades tenant ni la semántica financiera protegida.

Contrato: [Passkeys/WebAuthn](../backend/docs/PASSKEYS_WEBAUTHN.md).


## Sesión principal vs factores y cuotas (1.3.16)

- Un rechazo de credencial/factor conocido, recent-auth o challenge vencido
  no equivale a revocación de una sesión principal válida.
- Refresh transitorio429/5xx/red no borra la clave DPoP. No conceder sesión
  nueva sin renovación válida;401 terminal sí termina el vínculo.
- Renovación reactiva no reutiliza el mismo access token rechazado. Mantener
  single-flight y como máximo un reintento HTTP por sesión recuperable.
- Quota de password login no se consume por enrollment/step-up/passkeys/
  refresh de rutas distintas. Las keys autenticadas derivan de identidad
  verificada, no del navegador; no elevar ni eliminar protección brute force.
- La topología Nginx local habilita solo confianza loopback. Variar IDs/query
  no cambia el patrón de quota ni se confía indiscriminadamente en XFF.

[Contrato y validación](../backend/docs/MFA_PASSKEY_SESSION_AUDIT_1_3_16.md).

## Garantías: privacidad y validación de relaciones (2026-10-06)

- Permiso `guarantees.*` y tenant correcto no bastan: validar/archivar/cargar o
  leer documentos también requiere scope del recurso, sucursal y privacidad
  de cliente. Cambios globales no afectan préstamos activos fuera de scope.
- Estado de validación copiado al nuevo vínculo procede de persona bloqueada;
  orden persona→préstamo y relectura bajo lock impiden copiar estado previo a
  un rechazo concurrente. No cambia el criterio financiero de readiness.
- Documentos privados conservan historia; versiones por destino/tipo se asignan
  tras lock de destino. Declaración de valor no se redondea silenciosamente.
- Persona y vínculo tienen DTO diferentes: relación/condiciones son del vínculo.
  Codeudor y liberación legal no se infieren de un garante o su archivo lógico.

## Collections: lectura operativa y privacidad (2026-10-07)

- Mora no es DEFAULTED: atraso deriva de cuotas activas con saldo/vencimiento y
  fecha operativa autorizada. Collections consume autoridades; no altera balances,
  cronograma, pagos, castigo contable ni estado formal para ajustar una lista.
- Acceso a cliente compartido no concede otros préstamos: exports, historiales,
  recuperación aging y timeline respetan cartera actual y RLS de sucursal.
- Snapshot histórico no se reescribe para filtrar acceso. Evento de cobranza
  requiere `collections.view`; privacidad de archivados usa política Customers.
- Promesa/acuerdo no es pago: no crea allocation, movimiento de caja ni asiento.
  Cumplimiento automático necesita contrato, no inferencia por fecha/monto.
- Retry offline no devuelve una gestión de otro préstamo. Exportar cartera
  conserva permiso de export, máscara sensible, protección CSV y audit canónicos.

## Experiencia de cobro (2026-10-08)

- Las modalidades del pago de cuotas (cuota más antigua, varias, todo lo
  vencido, otro importe) eligen el monto del pago ordinario; no son tipos de
  pago ni cambian el reparto. El importe de N cuotas es el
  `cumulativeSettlementAmount` que suma el backend en centavos en el orden del
  repartidor; Angular no suma dinero ni lo suplanta si falta.
- La previsualización decide lo que un importe completa. Si completa menos
  cuotas que las prometidas, no se confirma: se vuelve a pedir el contexto.
- Mora causada es historia (incluye cobrada y condonada); mora pendiente es
  causada − cobrada − condonada. «Pendiente de cuota» y «Saldo pendiente» no
  incluyen mora; los saldos de la previsualización sí y lo dicen.

## Lecturas de Dashboard (Audit14)

- Inicio agregado no concede fichas identificables: detalle requiere permisos
  de cliente/dominio, lifecycle autorizado y mismo scope de cartera/sucursal.
  Función operativa no sustituye RBAC; tarea asignada no habilita cartera ajena.
- Tarjetas monetarias y gráfico de una respuesta `/dashboard` usan un snapshot
  read-only común; consultar no crea políticas, pagos, asientos ni cierres.
  Las transacciones financieras existentes conservan aislamiento por defecto.
- Resumen monetario de una página no se presenta como total de toda la búsqueda;
  HTTP fallido no equivale a importe cero. No se suman monedas sin FX canónico.

## Capital amortizado de Inicio (Audit14.1)

- Capital original y principal amortizado vienen del snapshot financiero
  canónico; Dashboard no reparte pagos ni calcula deuda paralela.
- Interés/mora/cargos no avanzan el indicador. Principal CONFIRMED sí, también
  abonos sin cuota; reverso ejecutado deja de contribuir conforme a Payment.
- Loan cerrado/sustituido/castigado no implica 100%. Resultado de workout es
  préstamo con base/historia propias, sin heredar porcentajes del origen.
- Sin desembolso/base válida: null/No disponible, no0 ficticio. Anomalía de
  rango: INCONSISTENT, nunca clamp. Presentación parcial no redondea a 100.
- Lectura conserva tenant/RLS/FORCE RLS/sucursal/cartera/archivo/permisos y
  snapshot común; Financial Core y sus suites P0 permanecen protegidos.


## Rondas históricas de cierre (Audit15.2)

- Cada cierre confirmado captura su UUID/ordinal/snapshot exacto en la misma
  transacción que estado vigente y auditoría. Fallo de cualquiera revierte todo.
- Rondas y metadata de reapertura son append-only para operación ordinaria;
  UPDATE/DELETE/TRUNCATE rechazados. Reapertura referencia una ronda, no la edita.
- Cierre vigente sigue tenant/date CLOSED/REOPENED. Día REOPENED no tiene ronda
  actualmente cerrada; historia nunca suplanta esa autoridad ni multiplica dinero.
- CLOSE/REOPEN y writers mantienen la barrera149 hasta fin de TX. No rondas
  adicionales por carrera o retry; UNIQUE tenant/closure/ordinal y tenant/round.
- Consulta requiere reconciliation.view + canViewAll; selector no concede scope
  empresarial. Tenant/RLS/FORCE RLS y FK compuestos preceden todo resultado.
- Runtime no propietario/NOBYPASSRLS solo SELECT en historia; captura acotada con
  contexto tenant/fixed search_path y no EXECUTE directo. ACL también tras restore.
- Migración conserva foto sobreviviente como LEGACY/0, no inventa ordinal ni
  importes perdidos. Recuperación insuficiente se declara; no auto-regularizar.
- Reportes actuales siguen una fila vigente/fecha; opt-in histórico presenta
  fotos individuales, nunca suma de rondas. Monedas/precisión/fechas intactas.
- No DOWN que destruya historia nueva. Backup/restore/rollback de código requieren
  compatibilidad de schema y preservar evidencia generada después del upgrade.

## Compatibilidad de baseline y actualización — Audit16.3

- Un checksum de backup verifica el archivo, no demuestra la ruta de upgrade.
- Una reconstrucción debe coincidir con las huellas canónicas de esquema y datos.
- El catálogo de compatibilidad debe coincidir con el destino y con el inventario
  publicado de upgrades/preflights/verifies. No contiene permisos ni reglas
  financieras y no sustituye las guardas del migrador.
- El baseline de origen y el esquema aplicado son datos distintos del ledger.
  El paquete conserva la evidencia por origen y destino, contrasta rutas
  heredadas y vincula la evidencia con su SHA-256 antes de empaquetar.
- Una ruta sin evidencia PASS se rechaza antes de cualquier escritura, incluidos
  bootstrap, ledger/checksums y GRANT runtime. No hay bypass de compatibilidad.
- No se fabrican originales, no se reescriben fingerprints, no se reparan datos
  ni se modifican migraciones históricas para conseguir soporte.
- El soporte para un ledger continuo y verificado no certifica drift manual de
  estructura/datos, un restore ajeno ni una instalación alterada.

## Consentimiento y seguridad de billing de suscripciones

- Plan/ciclo confirmados no cambian mientras se espera consentimiento; doble
  clic no abre otra contratación. El resumen usa autoridades backend frescas.
- expectedSelection compara condiciones, no autoriza dinero ni acredita
  interacción humana criptográficamente. El cuerpo remoto no lleva precio,
  impuestos, tarjeta completa ni valores inventados.
- UI y POST web bloquean cambios de plan sin condiciones previas verificables;
  una proyección del consumidor falsificada no autoriza #10 ni otra suscripción.
- Nuevas altas pagadas omiten la primera fecha para el cobro inmediato
  confirmado por el proveedor. No reutilizan trialEndsAt ni cambian fechas
  históricas. Respuesta incompatible requiere reconciliación sin replay.
- UNKNOWN no equivale a cero impuesto, pago rechazado ni lista vacía. Activa y
  tarjeta verificada no acreditan pago de suscripción ni liquidación.
- Pago remoto pendiente y fecha automática pasada/de hoy/ausente impiden un
  nuevo primer cargo manual. Recuperación de operación existente conserva
  Idempotency-Key y los controles del mecanismo durable.
- Se rechaza tenant_id remoto explícitamente distinto en la confirmación #4;
  no se expone ni persiste su proyección. Ausencia del campo no inventa prueba
  adicional; se conserva el vínculo por ID documentado.

## Cobro inicial SaaS confirmado

- Alta, verificación 3DS, cobro y activación de acceso son hechos distintos.
- Cada alta pagada nueva persiste una única operación monetaria correlacionada
  y su clave antes de #7. No se delega esta clave al navegador.
- El backend exige APPROVED de esa operación y el mismo pago completado en
  #8, mismo tenant/vínculo. Otro pago, uno anulado o una respuesta desconocida
  no autorizan acceso de pago, aunque el snapshot remoto diga activa.
- Consulta/reconciliación de lectura no repite alta/cobro/cancelación. Solo
  recuperación explícita del mismo comando puede reutilizar su clave.
- Incertidumbre de un cobro impide cancelar/reactivar. Decline definido permite solicitar
  cancelación y comprobarla; cancelada_pendiente no se presenta como final.
- No se regularizan automáticamente contratos históricos/importados;
  YA_SUSCRITO queda en revisión sin cobro. Precios/fechas reales no se reparan.


## Recuperación de billing e historia comercial

- Todo vínculo comercial requiere evidencia de pago aprobado y su mismo ID
  completado #8, incluido un contrato histórico ACTIVE. Nuevas altas además
  mantienen correlación con CREATE. El plan interno se identifica por el
  entitlement confirmado vigente, no por una proyección antigua del vínculo.
- La consulta nunca cobra, cancela ni regulariza contratos históricos. #4
  confirmado retira acceso según el estado aunque #8 falle después.
- Una resolución de estado debe demostrar intención, tenant, suscripción y
  estado autorizado. RECONCILIATION_REQUIRED no se modifica: se conserva y se
  anexa resolución en audit_logs; una operación de intención desconocida no se
  considera resuelta. No se elimina evidencia para desbloquear comandos.
- CANCELADA no es una cancelación futura. Una fecha pasada no promete acceso
  posterior; no se reemplaza por hoy ni se altera en el proveedor.
- #21 acredita aptitud/vence del método seleccionado, no lista completa,
  verificación 3DS ni vínculo efectivo por ID. La máscara histórica no es una
  tarjeta disponible. Error/restricción/no consulta no equivalen a lista vacía.
- Sin garantías por ID y obligaciones, no se emite permiso DELETE para una
  suscripción vinculada. Predeterminada no implica sustitución. Una cuenta
  cancelada no se desvincula para simular una nueva contratación.


- Reconciliación cancelada → expirada: la expiración no prueba cancelación.
  Solo intención acreditada y confirmación final posterior a la solicitud,
  unida a #4/snapshot por correlación, tenant, vínculo e ID remoto, permite
  resolver el comando pendiente. No se reutiliza una cancelación programada o
  anterior, ni evidencia ajena. Se preservan expirada y el bloqueo de pago.


- HTTP200 de reconcile no acredita resolución. PENDING/BLOCKED nunca producen
  confirmación visual de operación completada. Prueba suficiente bajo lock no
  se clasifica como ausente; el diagnóstico usa el lector canónico.
- Resolver un comando SaaS no habilita automáticamente acceso, cargos,
  eliminación de tarjetas ni nueva contratación terminal. El monto informado
  por el proveedor no se rotula total anual sin semántica acreditada.


- El diagnóstico missingEvidence no fabrica una intención ni confirmación y no
  autoriza resolución, cargo, tarjetas o derechos. EXPIRADA tampoco demuestra
  que un cambio activar se confirmó. La evidencia ajena/anterior/programada
  continúa siendo insuficiente para acreditar cancelación final posterior.
- Cobros reales para validar una recuperación requieren autorización expresa
  del propietario después de una transición contractual comprobada. Un PASS
  local nunca equivale a una validación real de AlgoBack o del banco.


- Un #5 final validado y auditado en la misma transacción que su comando
  SUCCEEDED no pierde su confirmación porque #4 ya indique expirada. La
  proyección exige identidad/correlación/tiempo y el último STATE_CHANGE del
  vínculo; un recibo viejo o programado no cierra una solicitud nueva. Un
  HTTP200 rechazado no es un recibo aceptado ni se resuelve por expiración.
- Diagnósticos del cliente AlgoBack incluyen solo clasificación MIME, causas
  acotadas, campos estáticos y tipos. Nunca cuerpos, valores recibidos,
  mensajes Zod, claves desconocidas, headers brutos ni tokens/PAN/CVC.


## Recuperación administrativa SaaS — 2026-10-14

La recuperación administrativa de cancelación requiere
intención original acreditada, mismo tenant/vínculo/contrato/operación pendiente,
confirmación externa posterior/no futura, dos actores delegados distintos y
estado terminal autorizado consultado por #4. No puede resolver un comando
posterior, borrar evidencia ni fabricar un recibo del proveedor. El estado actual
se conserva y no concede acceso pagado sin pago aprobado confirmado. Consultar
#21 no autoriza modificar tarjetas ni cobrar.

Procedimiento y límites: `backend/docs/ALGOBACK_BILLING_FINAL.md`.


## API W actualizada — 2026-10-14

Un ID remoto reutilizado no representa una única vida contractual: operación y
correlación actuales delimitan el acceso y los comandos. #4 alta_pagada:false
impide heredar pagos anteriores; activa sin prueba de pago no concede derechos.
La proyección tardía de otra generación se rechaza. Un token de eliminación vivo
impide iniciar un contrato que pueda perder su tarjeta por esa capacidad. No se
aplican límites de cambio programado antes del corte confirmado, ni derechos
superiores por un prorrateo cuyo pago permanezca incierto.

La confirmación terminal de #4 retira acceso aunque falle una consulta posterior.
Una proyección por sí sola no concede derechos: estado, plan y ciclo deben
coincidir con el snapshot confirmado. Conservar un pago histórico no activa
una vida finalizada ni resuelve una operación incierta.

El cierre técnico de un contrato terminal impagado no confirma por sí mismo
que se ejecutara una cancelación. La vía automática exige el contrato actualizado,
intención probada, intento único finalizado HTTP200/response-invalid anterior a
la observación, identidad explícita y alta_pagada:false en #4/#4, #8 completo vacío,
sin pagos locales ni otros comandos/generaciones incompatibles. Se conserva el
resultado original y se audita TERMINAL_UNPAID_CONTRACT, sin inventar CANCELADA.
Una fecha histórica vencida no bloquea el nuevo #2 permitido, ni autoriza cobrar
por sí sola. Pago y derechos nuevos siguen siendo confirmados por AlgoBack.

Contrato, límites y pruebas: `backend/docs/integrations/algoback-api-w-updated-contract.md`.

## I-2C1 — integridad de cuentas, alcance autorizado

Pasivo controlado: manual/apertura/origen falso prohibidos también para OWNER. Compensación única e íntegra: Caja física + CJ/EG + inverso del mayor existente + subledger + MOV + auditoría, un COMMIT. Aprobador distinto de solicitante y ejecutor. Sin sobregiro ni consumo de retenciones ajenas. Vencimientos efectivos aunque el job tarde; expiración/cancelación no contabilizan dinero. Préstamos independientes de accounts/account_id. Migraciones165–167 nuevas, sin modificar SQL<=164; no migración persistente autorizada en este corte. [Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRITY_PHASE_2C1.md).

## Revisión informativa de ahorro181

Los eventos de revisión son informativos, append-only y propios del tenant y
la declaración/version indicados. Ni una revisión favorable ni sus observaciones
conceden elegibilidad. El público no escribe decisiones ni consulta la base
Admin. Solo el contrato180 conserva autoridad financiera; la política de
suspensión no cambia. El custodio y la constancia humana no sustituyen la
aprobación segregada ni su ejecución. Confirmaciones entre bases se recuperan
con intenciones y recibos existentes, sin presumir atomicidad distribuida.

La identidad comercial declarada no puede sustituirse desde Configuración aunque
el tenant sea local/TRIALING y aún no tenga vínculo externo. La operadora se
resuelve por su identidad propia; no se cambia la cédula del suscriptor para
habilitar ahorro. El asistente debe exponer el motivo real de cualquier bloqueo.


## Compleción histórica de operadora

Una identificación ya fijada nunca se sustituye por el mecanismo182/183. Solo la
misma empresa DIRECT/COMPANY con identificación histórica ausente admite una nueva
versión documentada por autoridad de mantenimiento. La primera versión, obligaciones
y snapshots históricos permanecen inalterados. El recibo es append-only/RLS/FORCE;
no escribe el runtime público ni Admin. Completar identidad no concede elegibilidad.
La herramienta incluida se limita a datos sintéticos locales confirmados; no es
un mecanismo de regularización jurídica de datos reales ni de producción.


## Elegibilidad de ahorro: excepción expresa184

Solo el SUPERADMIN autenticado por el panel puede ocupar las tres etapas de una
decisión administrativa de ahorro; debe constar explícitamente en la decisión.
Ningún actor público o rol de menor autoridad obtiene esa excepción. La revisión
jurídica/documental, la elegibilidad y las operaciones financieras siguen siendo
controles separados. No se modifican180, snapshots ni obligaciones históricas.

## Extractos bancarios190

Importar y sugerir correspondencias no mueve fondos. La confirmación asistida debe
consumir evidencia única por empresa/banco/transacción en la misma transacción189
que acredita; rollback financiero o de auditoría revierte el vínculo. Banco, moneda,
importe, referencia y fecha deben corresponder; el reverso no libera evidencia para
reacreditar. Sigue prohibida autoconfirmación, incluso OWNER. La evidencia no se
reescribe ni elimina y permanece bajo FORCE RLS/sucursal; no acredita autenticidad
bancaria por sí sola. Sin cambios de préstamos, fórmulas, intereses o asientos previos.

## Reintento manual de débitos191

A lo sumo un adicional por ejecución fallida recuperable, con solicitud única e
inmutable. No reinicia intentos/max_attempts ni sustituye obligación, cuenta o mandato.
Ventana e intervalo vigentes, ambos permisos, motivo y SoD canónica; revalidación
financiera inmediatamente antes del cobro. Solicitud, intento, auditoría y dinero
atómicos; replay no ejecuta de nuevo. Fallos ambiguos, cuota pagada y mandato
revocado no autorizan el adicional.191 y baseline inmutables desde pruebas locales.

## Evidencia bancaria192

Un adjunto es evidencia opcional, nunca confirmación/acreditación/conciliación.
Archivo, vínculo, autor y fecha se conservan; archivo lógico no borra el original
ni modifica el comprobante financiero histórico. Tenant/sucursal/operación y SHA
se verifican al consultar/descargar.192 y baseline inmutables desde pruebas locales.

## Transferencias entre sucursales (193)

Entre sucursales solo se transfiere entre cuentas del mismo titular y moneda, con las reglas de 2E; el asiento lleva el débito en la sucursal de origen y
el crédito en la de destino, sin cuentas puente, y el pasivo total no cambia. La base lo exige (`ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH` y la guarda de
completitud). Quien opera debe ver ambas cuentas por la RLS de sucursal; no hay permiso ni excepción que lo relaje. Las transferencias internas nunca son
captación ni retiro en reportes ni en el Panel.
