# K5 · Arquitectura de cuentas de ahorro empresariales

**Diseño para revisión · 26 de noviembre de 2026.** La habilitación requiere una fase posterior, una política aprobada y autorización expresa para intervenir el Financial Core. Esta propuesta toma el esquema 209 como referencia de lectura y es independiente de la recertificación de K4-B.

## 1. Punto de partida

| Capacidad vigente | Uso en K5 |
| --- | --- |
| K0/K1 · `clients` y expediente societario | La cuenta referencia el mismo cliente `COMPANY`. La razón social, el RNC y los documentos provienen del expediente canónico. |
| K2/K4-A · relaciones, poderes, límites y modo de firma | Reutilizar las identidades de personas, la revisión de poderes y sus límites estructurados. `representationFor()` orienta: la decisión transaccional deberá volver a comprobar todas las fuentes. |
| K3/C1–C8 · KYB, beneficiarios finales, screening, PEP, AML y auditoría | Referenciar versiones y decisiones vigentes. La vista operativa recibe solo el resultado autorizado y la ruta de resolución, según permiso. |
| K4-B · constancias de admisión, firmas por versión y separación de funciones | Reutilizar el patrón y las reglas comunes que sean aplicables. Las firmas de un contrato de préstamo pertenecen a su propio instrumento. |
| Ahorros · productos versionados, apertura, operaciones, reservas, comprobantes y cierres | Mantener las cuentas, el motor de movimientos y los flujos existentes. En el esquema 209, `account_parties_company_guard_201` y `party_affiliations_company_guard_201` conservan el bloqueo. `customer_account_parties` incluye el valor `AUTHORIZED_SIGNER` en su catálogo, pero un segundo CHECK exige `PRIMARY_HOLDER`. Su FK al cliente tampoco representa a un apoderado que no es cliente. |

## 2. Elegibilidad y apertura

La admisión empresarial debe requerir conjuntamente:

1. Habilitación institucional expresa y vigente dentro de la autorización efectiva de captación, con los controles de licencia y revisión de plataforma existentes.
2. Producto de ahorro disponible y versión autorizada para empresas. Los productos existentes conservan su elegibilidad de personas. Las cuentas abiertas conservan las condiciones de la versión contratada. El cupo comercial y los límites operativos por producto se evalúan por separado.
3. Empresa aprobada y visible dentro de la empresa operadora, sucursal y cartera. Expediente societario, KYB, beneficiarios finales, documentos y screening se evalúan conforme a la política vigente. Una fuente indisponible, una cobertura parcial y una coincidencia por investigar conservan estados distintos. Su tratamiento queda a decisión autorizada de Cumplimiento. Una coincidencia por nombre no dicta un bloqueo financiero automático.
4. Poder vigente para la apertura y el instrumento que corresponda, con las firmas exigidas por la autoridad documentada. La revisión interna de la apertura exige a otra persona, incluso si el producto admite activación inmediata para personas naturales.
5. Afiliación válida cuando la institución o el producto la exige. La ruta empresarial sigue cerrada en estos productos mientras la afiliación empresarial carezca de una decisión separada y un mecanismo certificado.

Flujo propuesto: seleccionar la empresa y la versión del producto, consultar requisitos, registrar la solicitud, incorporar contrato y firmas, y someterla a revisión independiente. El contrato congela el titular, condiciones, versión y evidencia de aceptación. En K5-A, la preparación usa un expediente sin cuenta activa ligado a empresa y producto. En K5-B, queda vinculado una sola vez a la solicitud canónica. El mandato para una cuenta activa se comprueba por separado del poder usado para solicitar su apertura. Revalidar elegibilidad y poderes también al activar. La solicitud y el titular se guardan juntos, manteniendo el número y el estado inicial del flujo vigente. Activar asigna el número con la secuencia existente en la misma transacción. Si cambió la versión firmada, se requiere una nueva conformidad conforme a la política aplicable.

## 3. Modelo lógico propuesto

| Registro | Identidad y regla |
| --- | --- |
| Titular | Fila `PRIMARY_HOLDER` en `customer_account_parties`. FK por empresa operadora al cliente jurídico. Conserva unicidad e identidad histórica. |
| Política institucional | Versión C1 de una política de ahorro empresarial, diferenciada de la política K4. Estado inicial deshabilitado. Define categorías, condiciones KYB, actos habilitados y alcance de vigencia. |
| Elegibilidad por producto | Vinculada a la versión del producto. Las versiones históricas conservan su alcance. Una revisión de elegibilidad no altera tasas, moneda, comisiones ni límites contratados. |
| Designación de firmante | Registro por cuenta, con identidad de la persona natural canónica de K2, relación, poder y versión aprobada del límite. Permite personas relacionadas que carezcan de ficha de cliente propia. Representa la función `AUTHORIZED_SIGNER` en el expediente. Tiene actos, ámbito, vigencia, estado, evidencia, solicitante, revisor y eventos de sustitución o revocación. Se recomienda una relación específica de mandato operativo para mantener intacto el contrato actual de titularidad y evitar una doble fuente de firmantes. |
| Contrato y firmas | Instrumento versionado con huella y evidencia controlada. Una firma referencia persona natural, poder, versión del mandato y documento exacto. La constancia de captura no acredita por sí sola validez jurídica. |
| Autorización de operación | Constancia inmutable vinculada a la operación canónica, con tenant, cuenta, clase de acto, importe exacto y moneda cuando aplique, destino, revisiones de autoridad, identidad de firmantes, actores internos, vencimiento y huella de la instrucción. El consumo se vincula al hecho ejecutado; la tabla no contiene saldos ni asientos. |

El representante legal deriva su facultad de un poder. El firmante tiene además alcance explícito sobre una cuenta y un acto. El operador y el aprobador internos actúan como usuarios con RBAC y separación de funciones. Una persona puede aparecer en varios roles, pero cada autoridad se evalúa por separado y se aplican los impedimentos aprobados de conflicto de interés. Un vínculo societario, ser beneficiario final o ser Owner del sistema no concede facultades sobre una cuenta.

Usar claves y FK compuestas por tenant y relación, RLS forzada para expedientes y evidencias, proyecciones por cuenta/sucursal/cartera, e índices para cuenta, acto, vigencia y versión vigente. Las sustituciones y revocaciones conservan la evidencia y el historial, sin duplicar clientes ni crear cuentas de usuario para firmantes externos. Exigir personas distintas en la firma mancomunada, deduplicando su identidad real aunque tengan varios poderes o vínculos. Cada firma debe cubrir la misma instrucción. Composición de grupos, número de firmas, límites por acto, moneda, período y destino proceden del poder y la política aplicable. Un límite ausente solo podrá representar facultad sin tope si la fuente autorizada lo expresa. Cualquier acumulación aprobada se reserva y controla atómicamente con la operación, usando importes exactos y sin conversiones implícitas.

## 4. Operaciones y alcance de las intervenciones

| Operación | Reutilización y puerta futura |
| --- | --- |
| Depósito en efectivo | Mantener validaciones de cuenta, titular, depositante según el contrato vigente, jornada, efectivo y comprobante. Distinguir a quien entrega fondos de quien da una instrucción de la empresa. Cualquier excepción para depósitos por terceros requiere política aprobada. |
| Depósito por transferencia o cheque | Reutilizar registro, confirmación independiente, evidencias bancarias y conciliación. Revalidar la cuenta y la autoridad cuando corresponda al confirmar. Un extracto o documento adjunto no autoriza ni acredita fondos por sí mismo. |
| Retiro y pago desde cuenta | Poder para la disposición aplicable y firmas sobre importe, moneda y destino. Reusar reservas, umbrales, aprobación, ejecución y entrega de efectivo. El pago desde cuenta debe mantenerse bloqueado para empresas hasta validar explícitamente su acto y la identidad del titular de la deuda. |
| Transferencia interna | Comprobar autoridad sobre la cuenta de origen y elegibilidad de la receptora. Reutilizar búsqueda autorizada, reglas del destino, misma moneda, alcance de ambas sucursales, reserva y contabilización atómica. La búsqueda entrega solo el identificador permitido y la identificación proporcional del receptor. Incluye las variantes entre titulares y sucursales ya admitidas por el motor. |
| Transferencia externa de salida | La inspección de Ahorros confirma depósitos bancarios entrantes, transferencias internas y salidas de cierre por los mecanismos vigentes. No se identificó un flujo canónico de envío externo general desde Ahorros. Queda bloqueado hasta acreditar el canal, beneficiario, confirmación, idempotencia, liquidación, compensaciones y contabilidad con autorización específica. El adaptador bancario deberá reconciliar estados inciertos; un timeout no autoriza repetir el pago. |
| Débito automático | Firmar y aprobar el mandato por su cuenta, obligación del mismo titular y límites pactados. Aplicar los flujos vigentes de programación y reintento manual. El motor comprueba mandato, autoridad vigente, cuenta, préstamo, cuota, ventana y uso previo justo antes de cobrar. La revocación bloquea ejecuciones futuras y conserva las anteriores. La validez de delegaciones ya firmadas tras un cambio de representante es una decisión pendiente. |
| Cierre y devolución de saldo | Mantener solicitudes, reservas, controles y medios canónicos. La transferencia de cierre conserva destino del mismo titular. Separar facultad de pedir el cierre de facultad de recibir el saldo; hace falta un acto expreso de cierre. Definir un cauce autorizado si se pierde el último representante o cambia la elegibilidad, sin retener indefinidamente fondos ni crear una vía de operación comercial. |
| Reversos, cargos e intereses | Conservar compensaciones vinculadas al original, modos de salida y reglas existentes de intereses, comisiones e inactividad. Un reverso legítimo sigue la autorización propia del reverso. La expiración del poder original conserva la historia y no crea un permiso automático para disponer de fondos. |

Intervenciones de Financial Core propuestas para K5-B:

- **FC-K5-1 · Admisión.** Sustituir de forma puntual la compuerta del titular de Ahorros y exigir constancia al crear/activar la cuenta empresarial. La activación inmediata de personas sigue su contrato. Mantener la guarda de afiliaciones y la ruta K4-B.
- **FC-K5-2 · Disposición, confirmaciones y cierres.** Integrar en los servicios que ya crean o ejecutan los hechos la verificación empresarial y guardar su constancia. Exigir la misma cobertura en PostgreSQL para las rutas directas, aprobadas, en lote y los caminos de cierre o compensación que correspondan.
- **FC-K5-3 · Mandatos y reintentos.** Condicionar alta, activación y consumo del mandato empresarial en el motor canónico, incluido el worker y el reintento manual. Acreditar que los procesos internos legítimos de intereses, comisiones y compensaciones no se confunden con instrucciones de firmantes.

## 5. Autorización transaccional y revocación

1. Backend construye la intención normalizada desde sesión y datos canónicos. Vincula actor, cuenta, empresa operadora, sucursal, ámbito y referencia idempotente. Un replay autorizado devuelve el resultado confirmado. Un cambio de contenido con la misma clave falla.
2. Ejecutar mediante el punto de entrada transaccional existente. Diseñar el orden de bloqueos junto con Ahorros y K4-B. La intención o mandato y las cuentas mantienen su orden canónico, con cuentas múltiples ordenadas por ID. La validación de autoridad y su mutación deben compartir un ancla/versionado estable por empresa y, cuando aplique, cuenta. La revocación y las publicaciones usan el mismo protocolo y no bloquean cuentas en orden inverso. La primera certificación debe demostrar un orden compatible con períodos, Caja y los workers actuales.
3. Tras adquirir los bloqueos, comprobar la vigencia usando un instante de ejecución de base de datos y las revisiones vigentes. Mantener independiente la fecha operativa contable. Revalidar cambios de política, estructura, poderes, límites, cuenta, firmas, destino, cuota y fondos según corresponda. La aprobación anterior o una huella presentada por el cliente no bastan.
4. PostgreSQL debe vincular la constancia al acto y a su efecto en la misma transacción, con consumo único y sin escritura libre por el rol runtime. Las guardas verifican el vínculo y los datos canónicos con claves compuestas. El SQL directo carece de una señal de aprobación que pueda fabricar mediante una cabecera o una variable de sesión. Un rol de soporte/Admin no adquiere acceso a la constancia o la evidencia. Auditar actor, titular, aprobador, firmantes, revisiones, resultado y motivo con la retención vigente.
5. Si la revocación se confirma primero, la ejecución falla y la reserva se resuelve por las transiciones autorizadas. Si la ejecución se confirma primero, la revocación afecta las ejecuciones futuras. La carrera se decide en base de datos. Si cambian términos firmados, se recopilan firmas nuevas. Un rollback no deja débitos, créditos, numeración ni constancias de éxito parciales.

Invariantes a conservar: dinero exacto, saldo disponible menos reservas, doble partida, hecho contable único, referencia a los movimientos reales, comprobante inmutable, efectivo respaldado por jornada y denominaciones, conciliación y reversos compensatorios. El traspaso interno conserva la naturaleza de flujo interno en el panel y reportes, incluso al filtrar por sucursal. El modo de salida por pérdida de licencia se limita al propósito canónico y preserva fondos e historial.

## 6. Interfaces e integraciones

- **WebApp.** Cuentas y Cliente 360° muestran «Titular», «Firmantes» e historial autorizado en los componentes existentes. La apertura presenta disponibilidad por producto, pendientes de KYB, contrato y avance de firmas. Las fichas de firmante separan acto, límite, moneda y vigencia. Operaciones muestran una confirmación legible de importe, destino y aprobaciones requeridas. Los cambios de facultad usan confirmaciones, foco y teclado de los diálogos existentes. Los mensajes sensibles enlazan a Cumplimiento únicamente si el usuario tiene el permiso correspondiente.
- **Caja, Bóveda y Contabilidad.** Los mismos movimientos, arqueos, custodia, numeración y hechos del libro. Los comprobantes identifican al titular jurídico y, cuando esté autorizado, a quien recibe o entrega. Los reportes reutilizan proyecciones existentes respetando fecha, moneda, sucursal, permisos y privacidad.
- **Cumplimiento, AML y conciliación.** Detectar datos incompletos o desactualizados desde los expedientes originales. Los eventos AML mantienen su fuente canónica y la identidad del titular. La cobertura de un nuevo tipo o canal se prueba explícitamente. Registrar por separado a partes operativas solo dentro del ámbito autorizado. Los hallazgos confidenciales, constancias regulatorias y evidencias siguen en sus repositorios autorizados.
- **Mobile.** Mantener las consultas actuales a cuentas y movimientos. Compatibilidad con denominación jurídica y campos aditivos si resultan necesarios. Sin gestión de poderes, firmas ni operaciones, y sin trasladar datos de beneficiarios, firmantes o expedientes restringidos.
- **Admin.** Compatibilidad del esquema candidato y preflight antes de declararlo soportado. Mantener Admin004, el contrato de elegibilidad institucional y el acceso documental acotado. Los nuevos registros y funciones deben permanecer fuera de las concesiones del puente. Verificar negativos SQL, aislamiento, restauración y acceso legítimo a la evidencia institucional.

Usar permisos vigentes de Ahorros, sucursal, cartera, expedientes societarios y Cumplimiento. Separar efectivamente consulta, preparación, aprobación, revocación y ejecución. K5-A deberá identificar si queda alguna facultad sin un permiso equivalente y presentar ese vacío para aprobación antes de ampliar la matriz RBAC. La asignación de un firmante nunca concede acceso de operador, y la aprobación institucional de Ahorros no autoriza disponer de fondos de una empresa.

## 7. Plan de entrega y decisiones

| Fase | Alcance y criterios de salida |
| --- | --- |
| **K5-A · Fundamentos** | Con autorización de implementación, catálogo de política inactivo, elegibilidad versionada para futuro uso, designaciones y expedientes de contrato/firmas con auditoría, validadores de consulta y vistas que expliquen los requisitos. Los vínculos financieros y las afiliaciones de empresas continúan cerrados, también mediante SQL directo. Probar permisos, SoD, documentos, auditoría, deduplicación y compatibilidad descendente. |
| **K5-B · Habilitación financiera** | Tras la autorización explícita de FC-K5-1 a FC-K5-3, habilitar gradualmente las operaciones cubiertas por una política aprobada. Pruebas de concurrencia ejecución/revocación, dobles envíos y firmas sobre otras versiones, fondos insuficientes, reservas, vencimiento, cambios de política/poder y operaciones ya procesadas. Negativos de tenant, sucursal, cartera y SQL directo. Ejecutar P0-1 a P0-4, Financial E2E, PostgreSQL completo, regresiones de Ahorros/Caja/Contabilidad/AML, WebApp y Mobile de consulta, y compatibilidad de Admin. Transferencias externas y afiliaciones requieren cierre propio de sus dependencias. |

Cada fase que necesite persistencia añadirá una migración incremental con numeración coordinada después de verificar el último esquema aceptado y los trabajos paralelos. Diseñar preflight, verify, instalación limpia, upgrade y restauración desechable, incluyendo idempotencia y comparación semántica de las estructuras financieras. La desactivación debe cerrar altas y operaciones nuevas sin dejar fondos sin cauce, truncar historia ni regresar un esquema para eludir controles.

| Decisión pendiente | Responsable esperado |
| --- | --- |
| Instituciones y productos permitidos, y eventual afiliación de personas jurídicas | Institución y autoridad aplicable, con evidencia formal |
| Documentos y screening exigibles, sujetos, vigencia y tratamiento de cobertura parcial o discrepancias | Cumplimiento y autoridad institucional |
| Actos exactos de cierre, pago y recepción de saldo; límites, grupos y firmas; poder de suspensión urgente | Área jurídica y gobernanza institucional |
| Método y prueba de firma, renovación, revocación y conflictos cuando un firmante también trabaja para la institución | Área jurídica, Cumplimiento y seguridad |
| Alcance del mandato tras un cambio de representante y cauce de salida sin representante vigente, por revocación o pérdida de licencia | Institución, área jurídica y operaciones |
| Canal de transferencia externa, liquidación, reversos, límites y contrato de conciliación | Institución, integrador bancario y propietario del Financial Core |

**Verificación de esta fase.** Se contrastaron los contratos y guardas del repositorio. La validación funcional se reserva para las implementaciones autorizadas de K5-A y K5-B. La fase actual no habilita cuentas ni afiliaciones empresariales.

Referencias del proyecto: [Arquitectura K0–K5](BUSINESS_CLIENTS_KYB_ARCHITECTURE.md), [K2](K2_BUSINESS_STRUCTURE.md), [K3](K3_BUSINESS_KYB.md), [K4-A](K4A_BUSINESS_LENDING_FOUNDATIONS.md), [K4-B](K4B_BUSINESS_LENDING_GATES.md), [Financial Core protegido](../FINANCIAL_CORE_PROTECTED_BASELINE.md) e [invariantes](../INVARIANTS.md).
