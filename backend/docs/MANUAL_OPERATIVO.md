# Manual de usuario y operación de AlgoCrédito

**Referencia de interfaz:** AlgoCrédito 1.6.0, funcionalidades del catálogo hasta 230 y baseline de release 231. La instalación debe tener aplicado el esquema requerido por cada función. La disponibilidad también depende del plan, la modalidad, las habilitaciones institucionales, los permisos, la sucursal y, cuando aplica, la asignación de cartera. Consulta **Acerca de** (`/configuracion/acerca-de`) para identificar la instalación. Este manual se verificó contra las rutas, pantallas y documentación del proyecto. Su publicación no acredita pruebas de operación en vivo.

## Contenido

1. [Puesta en marcha, roles y jornada](#1-puesta-en-marcha-roles-y-jornada)
2. [Recorrido integrado](#2-recorrido-integrado)
3. [Clientes, socios y expediente](#3-clientes-socios-y-expediente)
4. [Préstamos, desembolso y pagos](#4-préstamos-desembolso-y-pagos)
5. [Ahorros y pago desde cuenta](#5-ahorros-y-pago-desde-cuenta)
6. [Mora, cobranza y proyección](#6-mora-cobranza-y-proyección)
7. [Caja, Bóveda y cierre diario](#7-caja-bóveda-y-cierre-diario)
8. [Cumplimiento](#8-cumplimiento)
9. [Contabilidad](#9-contabilidad)
10. [Conciliaciones](#10-conciliaciones)
11. [Centro de Reportes](#11-centro-de-reportes)
12. [Administración y módulos complementarios](#12-administración-y-módulos-complementarios)
13. [Diagnóstico y recuperación](#13-diagnóstico-y-recuperación)
14. [Índice operativo de los 50 reportes](#14-índice-operativo-de-los-50-reportes)

## 1. Puesta en marcha, roles y jornada

1. Abre **Puesta en marcha** (`/puesta-en-marcha`) y atiende los requisitos de la empresa.
2. En **Empresa y políticas** (`/configuracion/empresa`), revisa la identificación institucional, monedas habilitadas, modalidad operativa, reglas de aprobación y calendario. Prepara textos legales aprobados y plantillas en `/configuracion/plantillas`. Configura las numeraciones en `/administracion/numeraciones` donde aplique.
3. Crea sucursales, usuarios, roles y horarios. Asigna sucursal principal y adicionales, y revisa la matriz de acceso efectivo del usuario. Separa el rol, que concede permisos, del perfil operativo que habilita funciones como Cajero u Oficial de caja. Verifica también el alcance de cartera y los controles de MFA y reautenticación.
4. Configura los productos de préstamo y, si la institución está habilitada para captar, los productos de cuentas y requisitos de titular, afiliación, elegibilidad y cumplimiento. Un producto disponible para consulta puede seguir inhabilitado para contratar.
5. Antes de cursar operaciones, comprueba períodos y mapeos de Contabilidad, y en modalidad con Caja prepara operadores, fondos y denominaciones. Configura políticas y responsables de Cumplimiento. Habilita los canales de comunicación autorizados y prueba SMTP cuando corresponda.
6. Al entrar, revisa **Centro operativo** (`/operaciones`) y **Mis tareas** (`/mis-tareas`). Confirma empresa, sucursal, fecha operativa del servidor, jornada y tareas asignadas. La hora de tu computadora no determina la fecha de contabilización.

| Función | Quién la realiza | Qué debe comprobar |
| --- | --- | --- |
| Alta o solicitud | Operador autorizado | Identidad, sucursal, elegibilidad, datos, documentos y consentimiento. |
| Decisión | Revisor autorizado | Que dispone del alcance y es otra persona cuando se exige segregación de funciones. |
| Ejecución física | Cajero u oficial según la operación | Jornada o custodia, denominaciones, disponibilidad y comprobante. |
| Registro contable | Contabilidad o flujo automático del módulo | Período abierto, cuentas correctas, origen, moneda y cuadre. |
| Supervisión | Auditoría o supervisor del dominio | Historial, actor, motivo, evidencias y resultado. |

## 2. Recorrido integrado

Practica con una persona y montos sintéticos. Usa un préstamo vivo y una cuenta del mismo titular y moneda. Mantén a mano las referencias que devuelve cada pantalla.

| Paso | Acción | Resultado que permite continuar |
| --- | --- | --- |
| 1 | **Clientes → Nuevo cliente**. Completa identidad, sucursal y expediente. Envía a revisión si corresponde. | Cliente aprobado para operar y requisitos documentales vigentes. |
| 2 | **Préstamos → Nuevo préstamo**. Simula, registra la solicitud, completa evaluación, garantías y aprobaciones aplicables. Genera y registra la firma del contrato. | Préstamo listo para desembolsar. La simulación no crea el desembolso. |
| 3 | Desembolsa por el canal autorizado. | Desembolso confirmado y plan de pagos activo. |
| 4 | En **Pagos**, registra un primer cobro por el canal autorizado. Para efectivo con Caja, opera en la jornada aplicable. | Recibo, reparto entre componentes y saldo actualizado. Este cobro es opcional para abrir Ahorros. |
| 5 | En **Cuentas → Solicitar apertura**, elige al mismo titular y el producto. Revisa los requisitos. | Solicitud registrada o bloqueo con motivo. |
| 6 | Si aparece un requisito de **Cumplimiento** o afiliación, atiéndelo en la ficha o expediente y vuelve a validar. Un segundo usuario decide la apertura. | Cuenta activa y habilitada para la operación. Según política, el expediente puede bloquear desde antes de solicitar, al aprobar o antes de movimientos posteriores. |
| 7 | Desde la ficha de la cuenta, registra el depósito. Si es transferencia o cheque, sigue registro, confirmación y acreditación. | Movimiento asentado y comprobante. Verifica **saldo disponible**, que puede diferir del contable. |
| 8 | **Pagos → fuente Cuenta del cliente**. Selecciona el préstamo y la cuenta elegible, y documenta la autorización presencial. Si requiere aprobación, resuelve la solicitud en la bandeja de Cuentas. | Recibo del préstamo y comprobante del débito de la cuenta referenciados entre sí. |
| 9 | Coteja la cuota y el nuevo saldo de cartera, el movimiento de Ahorros y el asiento del mayor. Si hubo efectivo, coteja también Caja y el cuadre de la jornada. | La misma operación se puede seguir desde su documento original hasta los registros que afectó. |

**Ejemplo de control.** Si una cuenta comienza en RD$0, recibe un depósito confirmado de RD$5,000 y paga RD$1,200 de un préstamo, su saldo contable queda en RD$3,800 en ausencia de otros movimientos. Una reserva u otro mínimo puede reducir el disponible. Los RD$1,200 se reparten según el motor de pagos. El principal del préstamo baja solo por la parte aplicada a capital. El pago desde cuenta debita el pasivo de depósitos y no incrementa el efectivo de la gaveta. El depósito inicial sí afecta Caja si se recibió en efectivo.

## 3. Clientes, socios y expediente

1. **Clientes** (`/clientes`) → **Nuevo cliente**. Busca primero por documento o nombre. Selecciona persona física o jurídica y registra identificación, contacto, dirección, sucursal y demás campos exigidos. En empresas valida representantes y personas relacionadas en KYB.
2. Guarda y revisa el estado. Cuando corresponda, un revisor aprueba, devuelve para corrección o rechaza con motivo. La aprobación del cliente y la decisión de Cumplimiento tienen controles propios.
3. Abre la ficha para consultar documentos, préstamos, cuentas, garantías e historial. Desde **Socios y afiliaciones**, registra como socio al titular admitido cuando el producto lo exija. La afiliación por sí sola no abre cuentas ni deposita aportaciones.
4. Para grupos económicos, usa **Clientes → Grupos económicos** (`/clientes/grupos-economicos`). Revisa integrantes, evidencia y vigencia. Usa el flujo de decisión aplicable antes de confiar en la consolidación del reporte. En cotitularidad, registra las participaciones con su vigencia y evidencia. Verifica que el saldo por moneda se atribuya una sola vez.
5. Para documentar una corrección, abre el registro original y usa la acción permitida. Los traslados históricos y decisiones se consultan en su historial. Evita usar la sucursal actual como sustituto de la sucursal correspondiente al corte.

### Identidad, traslado y archivo

1. En la ficha, abre **Documentos → Documentos de identidad**. Selecciona tipo y archivo, guarda la cara correspondiente y verifica que la vista autorizada sea legible.
2. En **Ubicaciones**, abre el dato registrado y usa **Corregir esta ubicación** si se ofrece. En **Información general**, usa **Transferir cliente** para un traslado autorizado. Confirma destino, motivo y sucursal efectiva.
3. Abre el menú de la ficha para **Archivar cliente** o **Restaurar cliente**. Si la pantalla ofrece anonimización o eliminación definitiva, revisa el impacto y las restricciones antes de confirmar cada acción.

## 4. Préstamos, desembolso y pagos

### Solicitud y evaluación

- En **Productos de préstamo** (`/productos-prestamo`), consulta las condiciones vigentes. En **Préstamos** (`/prestamos`), selecciona cliente, producto, moneda, importe, plazo y frecuencia. Revisa la simulación y las condiciones congeladas en el expediente.
- Completa **Evaluación crediticia**, capacidad y documentos del solicitante. Registra garantes o garantías cuando corresponda. Para valoraciones, usa `/valoracion-garantias` con el alcance requerido. Revisa vínculo, titularidad, evidencia, tasación vigente y cobertura antes de decidir.
- Envía a revisión. Resuelve devoluciones en la misma solicitud y revisa que la versión aprobada corresponda a los términos finales. Genera el contrato desde la ficha, registra firma, fecha, firmantes y documentos. Los contratos firmados se conservan como versiones históricas.
- Usa **Desembolsar** cuando el expediente esté listo. Verifica canal, referencia, fecha operativa y fondos según el canal. Conserva el comprobante. Consulta el cronograma generado después del desembolso y confirma que el préstamo admite cobro. Si hubo error, usa el reverso autorizado y consulta el efecto sobre operaciones posteriores.

### Productos, contratos y garantías

- En **Productos de préstamo → Nuevo producto**, define importes, tasa, plazo y frecuencia. Usa **Añadir cargo**, **Añadir garantía** y **Añadir documento** según la política. Guarda y verifica que el producto pueda elegirse en una nueva solicitud.
- En **Documentos → Contratos**, abre el PDF para comprobar condiciones y titular. Usa **Registrar firma** y, cuando corresponda, **Adjuntar copia firmada**. Regresa a **Requisitos para desembolsar** para comprobar que se cumplieron todos los requisitos.
- En **Operaciones y garantías**, selecciona **Vincular garante** o **Vincular bien**, valida el expediente y carga los documentos de garantía. Cuando se autorice una desvinculación o archivo, documenta el motivo y consulta el historial.

### Cobro, abono y liquidación

1. Abre **Pagos** (`/pagos`) o la acción disponible en la ficha. Selecciona cliente y préstamo. Consulta cuota exigible, atraso y saldo. Distingue pagar cuotas, abonar a capital y liquidar.
2. Selecciona la fuente autorizada. En efectivo, registra según la modalidad y el contexto de Caja aplicable. Para medios bancarios, registra la referencia y verifica la evidencia conforme a la política. Para fondos de Ahorros, sigue el procedimiento de la sección 5.
3. Revisa el importe, la fecha y la vista previa que ofrezca la pantalla. Para liquidación anticipada vuelve a calcular si cambió la fecha, el préstamo o el importe. Confirma una sola vez y busca el resultado si el navegador perdió la respuesta.
4. Abre el recibo. Comprueba monto recibido, capital, interés, mora, cargos, saldo resultante y método de pago. La suma de lo aplicado debe explicar el cobro. Para ver el nuevo calendario tras un abono, vuelve a la ficha y consulta el cronograma actualizado.
5. Para corregir un pago confirmado, usa **Anular** o el flujo de reverso aplicable con motivo, autorización y reautenticación si se exige. Verifica el vínculo entre el original y el compensatorio en el préstamo, el medio de cobro y Contabilidad. Una reimpresión conserva número y contenido original y deja auditoría.

### Operaciones especiales

En la ficha o en **Operaciones del préstamo** (`/prestamos/:id/operaciones`), consulta transiciones disponibles para el estado. En refinanciaciones o reestructuraciones, vincula el préstamo de origen, conserva el expediente y valida el plan resultante y el tratamiento contable. Castigo, deterioro o recuperación llevan decisiones y evidencias distintas. Vincula recuperaciones entre préstamos únicamente con evidencia, importe atribuible, aprobación y trazabilidad del recibo. Ante una corrección, usa el reverso o la nueva revisión soportada por la pantalla.

## 5. Ahorros y pago desde cuenta

### Configuración y apertura

- En **Configuración de Cuentas** (`/configuracion/cuentas`), revisa clases y productos autorizados, versiones y condiciones. Comprueba mínimos, límites, intereses, comisiones, canales, requisitos de socios y aprobaciones configuradas. Activa solo los productos autorizados para operar.
- En **Cuentas** (`/cuentas`), elige **Solicitar apertura**, busca al titular aprobado y selecciona el producto. Lee el contexto de elegibilidad, corrige faltantes desde la ficha del cliente o Cumplimiento y envía la solicitud. Para personas jurídicas, consulta también **Preparación empresarial** (`/cuentas/preparacion-empresarial`) y los firmantes e instrucciones vigentes. El expediente empresarial por sí solo no concede la capacidad de operar.
- En la bandeja correspondiente, otra persona con permiso abre la solicitud, confirma titular, sucursal, condiciones, requisitos vigentes y producto. Aprueba o rechaza según lo documentado. Verifica el estado real en la ficha antes de recibir fondos. La solicitud no es un depósito.

### Habilitar Ahorros y publicar versiones

1. En **Configuración de Cuentas → Habilitación de tipos de cuenta**, revisa la capacidad de la institución. Si el asistente ofrece **Solicitar habilitación**, completa datos, representación, declaraciones y soportes. Consulta la solicitud hasta que figure habilitada.
2. En **Productos de cuentas → Nuevo producto**, elige un tipo habilitado, moneda, requisitos y límites. Guarda y verifica que pueda seleccionarse en una apertura.
3. Para cambios generales, abre **Nueva versión**, revisa la comparación, publica y verifica la vigencia en **Historial**. Las tasas de interés y las comisiones tienen solicitudes y decisiones propias.

### Operaciones de cuenta

| Operación | Cómo proceder | Qué comprobar al terminar |
| --- | --- | --- |
| Depósito en efectivo | Ficha de cuenta → depósito. Confirma titular, importe, moneda y jornada. Registra las denominaciones que recibe Caja y atiende el control adicional si aplica. | Crédito asentado, comprobante, efectivo recibido y disponible actualizado. |
| Depósito bancario o cheque | Registra instrucción, referencia, banco, fecha valor y evidencia. Otra persona verifica la recepción efectiva o cobro del cheque y decide. | El saldo aumenta cuando la cuenta se acredita. La instrucción recibida no es saldo disponible. |
| Retiro | Identifica al titular, consulta disponible, registra solicitud y completa aprobación o entrega según producto y umbral. | Débito, comprobante y egreso físico cuando se entregue efectivo. Revisa las reservas si queda pendiente. |
| Transferencia interna | Selecciona origen y destino elegibles, identifica a quien autoriza, revisa restricciones y confirma o somete a revisión. | Débito y crédito enlazados, moneda, comprobantes y estado coherentes en ambas cuentas. |
| Intereses | En **Intereses**, consulta devengo, capitalización, reservas, retenciones y liquidaciones disponibles. Sigue el flujo de propuesta, decisión y comprobante. | Devengar reconoce lo acumulado. Capitalizar lo acredita en cuenta. Reservar inmoviliza devengos para liquidación. Liquidar externamente produce un pago conforme a la configuración aprobada. |
| Comisiones | Consulta el cargo en el movimiento y las condiciones del producto. Si procede devolución, solicita revisión con evidencia. | Comprobante y asiento inverso enlazados si se aprueba. |
| Cierre | Usa la acción de cierre que ofrezca la ficha. Si queda saldo, usa el flujo de cierre con saldo habilitado y resuelve retenciones o bloqueos. | Estado final, liquidación y comprobante según corresponda. |
| Estado de cuenta | Selecciona rango, revisa apertura, movimientos y saldo final. Abre el comprobante de la operación que explica cada ajuste. | Saldo inicial más créditos menos débitos igual a saldo final en la moneda de la cuenta. |

**Retenciones y restricciones.** En la ficha, consulta **Retenciones y reservas** antes de comprometer fondos. Usa **Retener fondos** o **Liberar** únicamente para la retención y el motivo autorizados. Las acciones **Suspender**, **Reactivar** y **Aplicar** una restricción tienen efectos propios. Verifica el estado y el disponible después de cada cambio. En **Solicitudes**, confirma si la aprobación completa la operación o si aún falta la entrega en Caja.

Para **pago externo de intereses**, usa los canales visibles solo tras confirmar la política aprobada, elegibilidad del producto, cuentas y tratamiento fiscal vigentes. En efectivo, verifica el egreso de Caja, bruto, retención, neto y comprobante. En transferencia, el proveedor incorporado para el candidato es **simulado**. Una orden incierta mantiene la reserva. Consulta su estado y verifica la confirmación antes de intentar otra orden. Los devengos liquidados externamente no se capitalizan también. [Contrato de efectivo](../../docs/R42A21_CASH_INTEREST_SETTLEMENT.md) · [Contrato de transferencia simulada](../../docs/R42A3_BANK_INTEREST_SETTLEMENT.md).

### Pagar cuotas o abonar capital con fondos de Ahorros

1. En **Pagos**, selecciona el préstamo del titular y la fuente **Cuenta del cliente**. Usa una cuenta activa del mismo titular y moneda que permita esa operación. La persona que cobra necesita `payments.create` y `accounts.loan-payments.create`.
2. Comprueba disponible, identificación presencial, autorización y referencia única. Registra el método de consentimiento que admite el sistema.
3. Si el monto supera el control del producto, consulta la solicitud pendiente. Los fondos pueden quedar reservados. Otra persona autorizada decide desde Cuentas. Revisa el estado antes de registrar otro pago.
4. Tras la ejecución, coteja el recibo del préstamo, el comprobante de cuenta y el asiento. El débito de la cuenta y el reparto del préstamo se confirman juntos. No se cuentan billetes para ese pago.
5. Si existe un mandato de débito automático, consulta su estado, próxima ejecución y excepciones. Ante insuficiencia o rechazo, resuelve el motivo antes de usar un reintento manual disponible. Comprueba si ya existe cobro o reserva.

[Requisitos, contabilidad y reversos del pago desde cuenta](accounts/CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md) · [Ciclo de clientes, socios y cuentas](accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md).

## 6. Mora, cobranza y proyección

| Pregunta | Dónde | Cómo leer el resultado |
| --- | --- | --- |
| ¿Quién debe una cuota hoy? | **Cobranza** (`/cobranza`) y **Clientes en mora** en Reportes. | Filtra por sucursal y cartera autorizadas. Abre el préstamo y contrasta cuota vencida, saldo pendiente, días de atraso y pagos. Separa cuota vencida de saldo total del préstamo. |
| ¿Cuánta cartera hay por tramo? | **Análisis de cartera** (`/analisis-cartera`) y **Cartera por antigüedad**. | Lee los tramos en la fecha indicada y separa monedas. Para períodos históricos usa observaciones existentes y revisa cobertura. |
| ¿Cuánto capital está en riesgo? | **PAR30, PAR60 y PAR90**. | Divide el capital pendiente total de los préstamos que superan el umbral aplicable entre el capital bruto expuesto de la cartera activa, por moneda. El indicador mide exposición de los préstamos, no solo el importe de sus cuotas vencidas. |
| ¿Cuánto está previsto que venza? | **Reportes → Proyección de cobros** (`/reportes/collection-projection`). | Indica el rango de vencimiento y aplica filtros. La fuente es el pendiente en el cronograma, no una predicción ajustada por probabilidad ni dinero cobrado. Usa el reporte de cobros para el realizado. |
| ¿Qué gestiones produjo un cobro? | **Cobranza**, **Metas de cobro** (`/metas-cobro`) y reportes de recuperación y productividad. | Vincula el recibo verificable cuando proceda. Las atribuciones entre préstamos requieren evidencia y decisión. Un recibo sin vínculo puede formar parte del cobro real sin atribuirse al gestor o crédito de origen. |

**Trabajo diario de cobranza.** Filtra los pendientes y abre el expediente. Registra fecha, canal, resultado, responsable y próxima acción. Si hay un compromiso, registra promesa con monto y fecha. Usa la bandeja para identificar vencidas o incumplidas. Trabaja segmentos en **Gestión de cartera** (`/gestion-cartera`) y consulta tasas en `/analisis-cartera/tasas`. Un compromiso o una gestión no registra un pago.

**Mora y condonaciones.** Si el monto difiere de lo esperado, compara fecha operativa, política aplicable, cuota más antigua impaga, repartos, pagos y reversos. Tramita una condonación desde **Condonaciones** (`/condonaciones`) cuando esté autorizada. Revisa el componente afectado y el saldo después de la decisión.

**Ejemplo de proyección.** Si tres cuotas tienen pendientes de RD$800, RD$1,000 y RD$1,200 y vencen dentro del rango, la proyección muestra RD$3,000 para esas cuotas. Si el reporte de cobros muestra RD$900 en el mismo rango, ese dato corresponde a recibos registrados bajo sus propios filtros. Antes de calcular cumplimiento, comprueba si ambos reportes cubren las mismas sucursales, monedas y conceptos, y cómo se tratan anticipos y mora anterior.

## 7. Caja, Bóveda y cierre diario

**Caja** (`/caja`) requiere habilitación institucional, permisos, sucursal y perfil operativo. Un registro por medio bancario puede necesitar referencia, pero no representa billetes en gaveta. La Bóveda, la custodia del oficial y la gaveta del cajero son ubicaciones diferentes.

### Preparar ventanillas y custodias

En **Caja y Bóveda → Administración → Nueva caja**, elige sucursal, nombre, código, tipo y moneda. Marca una caja predeterminada si corresponde. Confirma que está activa y revisa las asignaciones de cajeros y oficiales. Crear una caja configura la ventanilla. El nombramiento operativo como Cajero u Oficial de caja y la asignación física vigente son distintos del permiso del rol. Una persona con permiso pero sin nombramiento no aparece como participante válido de una operación nueva. Para administrar la bóveda se conserva el acceso directo del propietario comprobado o del oficial asignado con el permiso correspondiente.

### Jornada normal, desde apertura hasta cierre

| Paso | Quién | Qué hacer en AlgoCrédito |
|---|---|---|
| 1 | Responsable de bóveda | En **Bóveda y efectivo → Efectivo**, abrir día y contar físicamente. Si hay efectivo nuevo, registrarlo con origen y denominaciones; no fondear de nuevo para desbloquear un cierre. |
| 2 | Oficial de caja | Abrir **Mi custodia** y contar lo recibido. En **Cajas bajo esta custodia**, elegir la caja asignada y **Entregar fondo inicial**. |
| 3 | Cajero | En **Caja → Operación**, seleccionar **Abrir caja: confirmar fondo** y hacer su propio conteo. La jornada empieza al confirmar. |
| 4 | Cajero | Operar desde Pagos, Préstamos, Ahorros y Caja según los permisos. Para más efectivo, el oficial usa **Fondo adicional**; el cajero lo cuenta y confirma. Un arqueo documenta un conteo, no mueve fondos. |
| 5 | Cajero y oficial | El cajero selecciona **Cerrar caja**, cuenta y envía a revisión. El oficial revisa y aprueba o devuelve con motivo. Resolver diferencias según corresponda. |
| 6 | Cajero | En **Caja → Operación → Continuar cierre de caja**, o **Jornadas → Ver detalle**, seleccionar **Devolver efectivo al oficial**. La jornada aprobada indica el monto pendiente y oficial de origen. Registrar denominaciones reales. No necesita el permiso general de solicitar transferencias. |
| 7 | Oficial | En la misma jornada o **Bóveda y efectivo → Efectivo por recibir y contar**, confirmar la devolución con su propio recuento. Volver al detalle y seleccionar **Cierre definitivo** cuando no quede efectivo por entregar. |
| 8 | Oficial y supervisor autorizado | Cuando todas las cajas de la custodia estén cerradas y no haya entregas o traspasos pendientes, declarar el cuadre de custodia, revisar/aprobar de forma independiente y cerrar. El remanente declarado retorna a Bóveda al cerrar custodia. |
| 9 | Responsable de bóveda y supervisor | Cerrar el día de Bóveda cuando no haya pendientes; finalmente cerrar **Centro operativo → Fecha operativa**. El período contable se cierra por separado. |

**Si trabajan varios cajeros:** cada uno opera su caja y jornada, aunque compartan oficial. El oficial ve las jornadas pendientes en la custodia y abre su detalle sin mezclar conteos. La custodia permanece abierta hasta completar cada cierre de caja.

**Si aparece un bloqueo:** si la custodia receptora no está abierta, pulsa **Revisar custodia original** si estás autorizado. Una custodia enviada, en revisión, aprobada o rechazada puede reabrirse solo con permiso, motivo y fecha aún abierta. Una custodia definitivamente cerrada y un día de Bóveda cerrado son terminales: no se reabren ni se reemplazan con dinero ficticio. Si la situación histórica impide la recuperación por el flujo normal, debe investigarse y conciliarse. Cuando exista efectivo real y una custodia abierta elegible, el responsable autorizado puede tramitar la devolución formal de cajero a oficial por Transferencias de efectivo, con el despacho y recuento de recepción correspondientes. Nunca reabras una custodia terminal ni inventes un fondo.

Si registraste mal una devolución y el efectivo todavía no cambió de manos, usa **Cancelar devolución pendiente**, indica el motivo y vuelve a contar. Una entrega confirmada no se cancela. Si existen traspasos en curso, resuélvelos desde **Bóveda y efectivo → Transferencias de efectivo**. Las transferencias ordinarias solo ofrecen participantes de Caja vigentes según sucursal, moneda y estado; los traslados entre bóvedas mantienen su circuito autorizado.

**Controles del supervisor.** Usa los reportes 31 a 34 para conciliar movimiento, jornada, documentos y custodias. Comprueba el signo y el alcance de cada total. Por ejemplo, un fondo trasladado desde Bóveda disminuye una custodia y aumenta otra cuando se completa el traslado. Sumar ambos como ingresos del negocio duplicaría el movimiento.

**Numeraciones.** Revisa las series de ingresos y egresos en el perfil operativo y las numeraciones comerciales en su pantalla. El siguiente número solo se puede adelantar. Antes de retirar a un operador o cambiar su asignación, resuelve sus jornadas, diferencias y fondos bajo custodia.

[Flujo de Caja](cash/CASH_FLOW.md) · [Flujo de Bóveda](cash/VAULT_FLOW.md) · [Estados y transiciones](cash/STATE_MACHINES.md).

## 8. Cumplimiento

**Preparar el acceso del oficial.** En **Equipo → Roles → Nuevo rol**, puedes
partir de **Cumplimiento · consulta**. Este perfil permite consultar clientes y
expedientes en las sucursales autorizadas. Comprueba en la matriz de acceso
efectivo si otro rol concede **Crear clientes** o limita la visibilidad a la
**cartera asignada**. Si esa función ya no le corresponde, cambia el rol
principal o retira el adicional que la concede. Revisa las sucursales del
usuario y tramita por separado su designación y cualquier permiso confidencial.

| Área | Ruta | Procedimiento y resultado esperado |
| --- | --- | --- |
| Gobierno | `/cumplimiento` | Revisa responsables, designaciones, políticas, cobertura y pendientes. Verifica que la asignación y los permisos estén vigentes antes de decidir o exportar. |
| Debida diligencia KYC | `/cumplimiento/expedientes` | Abre la bandeja y el expediente. Completa identificación, perfil, propósito, origen de fondos y documentación que exige la institución. Evalúa riesgo, justifica el resultado y envía a revisión. Atiende solicitudes de corrección y vencimientos. Regresa a Cuentas o Préstamos y verifica que su bloqueo específico quedó resuelto. |
| Debida diligencia KYB | `/cumplimiento/kyb` | Revisa registro de la empresa, propiedad, beneficiarios finales, representantes, poderes y vigencias. Conserva evidencia y usa el flujo de revisión aplicable. Verifica aparte la instrucción de firmantes antes de operar una cuenta. |
| Screening y PEP | `/cumplimiento/screening` | Selecciona al sujeto. Antes de interpretar el resultado, revisa las fuentes utilizadas y su vigencia. Abre coincidencias, compara identificadores y documenta su resolución. Un resultado sin coincidencias solo describe lo que cubrió esa verificación. |
| Monitoreo AML | `/cumplimiento/monitoreo` | Consulta reglas, ejecuciones y hallazgos. Revisa el período, los hechos y su cobertura. Asigna o remite según el flujo disponible. Documenta la decisión y seguimiento. Un hallazgo es una señal para revisión. |
| Investigaciones | `/cumplimiento/investigaciones` | Accede con designación y permiso explícitos. Consulta hechos, asignación y evidencias. Documenta decisiones, revisiones y escalamiento en el expediente restringido. Comparte resultados solo por los canales autorizados. |
| ROS y RTE | `/cumplimiento/reportes-regulatorios` | Elige el tipo y la revisión. Prepara evidencia, revisa origen y período, tramita aprobación independiente y consulta la versión sellada. Genera los artefactos internos de la revisión apta para expedición. Conserva versión, huella y constancia del trámite cuando corresponda. PDF, Excel, CSV y JSON interno no constituyen por sí mismos una presentación oficial. |
| Programa anual | `/cumplimiento/programa-anual` | Selecciona año. Registra obligaciones, actividades, capacitación, controles, hallazgos y remediaciones con responsables y fechas. Adjunta evidencia y revisa revisiones y vencimientos. Consulta **Informe** para la gestión del año. |

**Acceso y confidencialidad.** Abrir Cuentas, Clientes o el Centro de Reportes no da acceso a investigaciones ni a ROS/RTE. Los permisos de consulta, generación y descarga se evalúan por separado. Los derivados de expedientes se descargan desde su contexto restringido. Los archivos mantienen la clasificación de su fuente. Conserva las advertencias sobre listas incompletas y verifica el procedimiento oficial antes de presentar información regulatoria. [Procedimientos C1–C8](../../docs/compliance/) · [Matriz de reportes 44–49](../../docs/REPORTS_R3_INSTITUTIONAL_MATRIX.md).

## 9. Contabilidad

Abre **Contabilidad** (`/contabilidad`). Usa **Configuración** para cuentas y reglas, **Control contable** para incidencias, **Estados financieros** para consultas, **Conciliaciones** para cruces y **Gestión fiscal** cuando esté habilitada. Los usuarios de lectura necesitan permisos adicionales para proponer, decidir, modificar, cerrar o exportar.

### Preparar la contabilidad

1. En **Configuración contable**, inicializa o revisa el perfil aplicable. En **Plan de cuentas**, revisa código, naturaleza, jerarquía, estado y si la cuenta admite movimientos. Identifica cuáles están controladas por auxiliares.
2. En **Mapeo entre operaciones y cuentas** y **Roles de cuenta del reparto de cobros**, configura cuentas autorizadas por operación, sucursal y moneda, según proceda. Distingue la cuenta de control del medio de cobro y las cuentas de cada componente.
3. En **Períodos contables**, comprueba el período de la fecha en la que se asentará el hecho. Si la institución está adoptando el sistema, prepara saldos de apertura con evidencia de origen, fecha, moneda y conciliación con auxiliares. Usa el tipo de asiento de apertura y su aprobación.
4. En **Mapeos de presentación**, prepara una versión para Situación financiera y Resultados. Clasifica las cuentas que admiten asientos una vez cada una. Revisa la vista previa por cuenta y línea, la naturaleza y el cuadre. Envía la propuesta y solicita revisión independiente. Consulta la vigencia efectiva para cada corte. Una nueva versión cambia la presentación de los cortes a los que aplica. Los asientos originales se conservan.

### Entender y rastrear un asiento

Un **hecho** es la operación de origen. El **asiento** registra sus líneas de Debe y Haber en el Diario. El **Mayor** reagrupa esas líneas por cuenta. Cuando hay varias líneas, verifica que Debe y Haber cuadren en la moneda de la operación y que el total por componente coincida con el comprobante.

| Operación confirmada | Debe | Haber |
| --- | --- | --- |
| Desembolso externo de préstamo | Cartera de préstamos | Cuenta de control del medio de desembolso. |
| Cobro de préstamo por caja o banco | Cuenta de control del medio de cobro | Cartera por capital y cuentas definidas para interés, mora y cargos. |
| Depósito en efectivo en Ahorros | Control de efectivo | Pasivo de depósitos del cliente. |
| Acreditación bancaria de depósito | Banco receptor | Pasivo de depósitos del cliente. |
| Retiro en efectivo de Ahorros | Pasivo de depósitos | Control de efectivo. |
| Pago de préstamo desde Ahorros | Pasivo de depósitos | Reparto canónico del préstamo, según sus componentes. |
| Liquidación externa de intereses | Intereses por pagar por el bruto | Control de efectivo o banco por el neto y cuenta de retenciones cuando aplique. |
| Reverso | Líneas de sentido contrario al hecho original según el flujo | Referencia al asiento y comprobante originales. |

Los nombres de la tabla describen roles contables. Verifica las cuentas y líneas concretas de tu institución en el asiento. Para rastrear, busca el comprobante original, anota su referencia, abre **Libro diario**, filtra fecha y sucursal y abre el asiento. Sigue una línea hasta el **Mayor general** para verificar el acumulado y vuelve al detalle de la operación. Para el ejemplo de RD$1,200, si el recibo indica RD$950 a capital y RD$250 a interés, verifica Debe RD$1,200 en el pasivo de depósitos y Haber RD$950 y RD$250 en las cuentas del reparto aplicable.

### Asientos manuales, pendientes y reversos

1. En **Asientos manuales y saldos de apertura**, elige el tipo, fecha, sucursal, moneda y motivo. Agrega cuentas y líneas admitidas, con referencia y evidencia de soporte. Comprueba Debe = Haber y selecciona **Guardar borrador**.
2. Otra persona con permiso revisa el borrador en la bandeja y selecciona **Asentar** tras comprobar las líneas, el origen y la clasificación. Confirma el estado asentado y consulta el asiento en Diario y Mayor. Usa el flujo de origen para corregir hechos de auxiliares o cuentas bajo control.
3. Para un asiento asentado, solicita reversión con evidencia y motivo. Otra persona resuelve cuando corresponde. Abre el asiento compensatorio y coteja ambos. Si el asiento nació en un módulo, inicia la corrección en ese módulo para mantener sincronizados comprobantes, auxiliar y mayor.
4. En **Control contable**, distingue **Operaciones sin cuenta configurada** de **Hechos de negocio sin contabilizar**. Identifica referencia y causa, corrige el mapeo o requisito autorizado y usa la acción de resolución. Los flujos que exigen contabilización íntegra pueden rechazar desde el origen. Antes de volver a capturar una operación, comprueba si el hecho original quedó confirmado o pendiente.

### Leer estados financieros y cerrar

| Vista | Qué filtrar | Qué validar |
| --- | --- | --- |
| Situación financiera | Fecha de corte, sucursal, moneda y comparativo. | Activo = pasivo + patrimonio. Comprueba mapeo aplicable a cada corte, resultado no cerrado y cuentas sin clasificar. |
| Resultados | Inicio, fin, comparativo y acumulado. | Ingresos menos gastos según mapeo y tratamiento del asiento de cierre. Abre las cuentas que explican variaciones. |
| Flujo de efectivo | Período, comparativo y filtros financieros. | Efectivo inicial más flujos netos igual a efectivo final en el mismo alcance. Revisa reclasificaciones y transferencias internas excluidas. |
| Balance de comprobación | Período, cuenta y moneda. | Saldos iniciales y finales, débitos y créditos. Revisa el cuadre dentro del universo autorizado. |
| Libro diario | Fecha, origen, cuenta o referencia según filtros nativos. | Cada asiento cuadra y referencia el hecho. Identifica reversos y cierres. |
| Mayor general | Cuenta, moneda, sucursal y rango. | Apertura, movimientos y acumulado. Coteja contra Diario y contra el auxiliar cuando aplique. |
| Cambios en patrimonio | Período, cuenta patrimonial y comparativo disponible. | Apertura más movimientos patrimoniales igual a cierre. |

Antes de cerrar, resuelve eventos pendientes, confirma cuadre, auxiliares y conciliaciones, verifica estados y guarda los reportes autorizados con su corte. En **Períodos contables**, usa el diálogo de cierre y documenta los controles requeridos. Para reapertura, usa el flujo independiente con motivo y autorización. Para exportar a otro sistema, genera un lote desde **Exportación hacia sistemas contables externos** y verifica rango, moneda y contenido antes de usarlo. Ese lote se distingue de un reporte PDF de consulta.

### Bancos, gastos y nómina por pagar

En **Registros → Operaciones**, vincula el banco al mayor seleccionando sucursal, moneda y cuenta aprobada. Verifica el vínculo antes de confirmar depósitos o abrir una conciliación. En **Gastos y cuentas por pagar**, registra proveedor o concepto, importe, fecha y evidencia. Según el flujo, deja el gasto pendiente o usa el medio autorizado de pago. Si hay salida de efectivo, ejecuta y coteja en Caja. En **Nómina por pagar**, revisa el importe generado y su estado antes de liquidar para evitar una segunda contabilización.

### Fiscal y comprobantes

En `/contabilidad?tab=FISCAL&fiscal=registro`, filtra período, estado y tipo aplicable. Contrasta NCF/e-CF, referencia al asiento, impuestos, notas y anulaciones. Abre el comprobante fuente y verifica totales por moneda y sentido. La exportación interna no equivale a declaración. Los procesos fiscales específicos conservan sus rutas y controles.

## 10. Conciliaciones

| Control | Cómo hacerlo | Evidencia |
| --- | --- | --- |
| Detección financiera transversal | **Centro operativo → Conciliación** (`/conciliacion`). Ejecuta detección, abre el hallazgo y compara el pago, desembolso, recibo o calendario con su origen. | Hallazgo, responsable, motivo y referencia de la corrección. Detectar no crea compensaciones. |
| Auxiliares vs. mayor | **Contabilidad → Control contable** (`/contabilidad?tab=CONTROL`). Selecciona corte, moneda y sucursal según alcance. Revisa Préstamos, Ahorros, Caja y Bóveda por separado. | Auxiliar y mayor al mismo corte, diferencia, pendientes y reversos. Si un corte histórico carece de fuente comparable, conserva la indicación de cobertura. |
| Bancos vs. mayor | **Contabilidad → Conciliaciones**. Selecciona banco, cuenta, moneda y período. Comprueba el saldo inicial y final. Importa el extracto con el perfil real de columnas, fechas y formato de la institución. Revisa errores y duplicados antes de conciliar. | Extracto original, saldos, referencias y partidas con su estado. La importación no crea movimientos ni asientos. |
| Cruces bancarios | Revisa propuestas automáticas. En manual, elige partidas del extracto y registros existentes del mayor para cruzar uno a uno o por grupo. Verifica coincidencia de moneda, referencia, corte y monto disponible. | Vínculo, autor, aprobación independiente cuando aplica, historial de reverso y saldo pendiente. |
| Diferencia bancaria | Deja como pendiente lo que no puedas identificar. Distingue comisión, transferencia, depósito, retiro y reverso con la evidencia del banco. Si falta un registro válido, deriva al módulo dueño. | Antigüedad, motivo y trazabilidad hasta la resolución. Evita forzar cruces para cuadrar. |

Para comprobar el extracto, concilia saldo inicial más aumentos menos disminuciones según el sentido del estado bancario. No interpretes una columna llamada «débito» sin comprobar cómo la usa el archivo. Mantén separadas **diferencia de saldo**, **partida en tránsito** y **diferencia de cruce**. Si corriges un cruce, usa el reverso de conciliación con motivo y vuelve a cruzar cuando corresponda. [Contrato del reporte 35 y de auxiliares](../../docs/REPORTS_R4_INSTITUTIONAL_CATALOG.md).

## 11. Centro de Reportes

### Consultar, comparar y exportar

1. Abre **Centro de Reportes** (`/reportes`) o entra desde el módulo de origen. Busca el reporte por nombre y revisa si utiliza el visor común o una pantalla propia.
2. Configura los filtros disponibles. Usa **fecha de corte** para una posición, **desde/hasta** para movimientos del período y **fecha de vencimiento** para el cronograma. Selecciona sucursales, moneda, producto, estado o responsable según la consulta.
3. Lee título, alcance, corte, fuente y advertencias. Abre el detalle para comprobar el origen. Un cero indica un resultado calculado con ese alcance. Una celda sin valor puede indicar cobertura insuficiente, clasificación pendiente o falta de un denominador válido.
4. Exporta **PDF** para lectura, **Excel (.xlsx)** para análisis y **CSV** para intercambio. Usa desde la misma consulta los filtros y el mismo alcance. Verifica que los importes mantienen signo y moneda. Cuando compares totales, distingue las filas visibles de la página de las filas incluidas en la salida completa.
5. Para cotejo, conserva fecha y filtros, cuenta registros y contrasta controles de apertura, débitos, créditos y cierre con el registro de origen. Si trabajas con datos que cambian durante la consulta, registra cuándo se generó cada salida. Separa las monedas y evita sumar personas repetidas entre sucursales o grupos.
6. Las exportaciones de listados transaccionales y las del Centro pueden tener opciones distintas. Revisa los límites, advertencias de recorte y enmascaramiento. Repite con un rango más acotado si el visor rechaza una extracción por su tamaño.

### Reportes recientes que requieren especial atención

- **Rentabilidad.** Verifica moneda base, apertura acreditada y metodología aprobada vigente. ROA = resultado neto ÷ activo promedio. ROE = resultado neto ÷ patrimonio promedio. El promedio usa el saldo de la víspera del inicio y el del cierre. Margen financiero = interés neto ÷ ingreso bruto clasificado. Eficiencia = gasto operativo no financiero ÷ ese ingreso bruto. El interés neto resta los gastos por intereses de los ingresos por intereses. El ingreso bruto suma el interés neto y los demás ingresos clasificados. En **Metodología de rentabilidad**, prepara la clasificación, revisa la cobertura de cuentas y solicita aprobación independiente. Consulta la versión aplicada, las exclusiones y los denominadores antes de publicar las razones.
- **Desempeño y metas por sucursal.** Abre `/reportes/branch-institutional-goals` o la gestión desde Sucursales. Propón indicador, sucursal, período, fórmula, sentido, moneda si aplica, responsable, objetivo, ponderación y vigencia. Tramita revisión independiente. En la consulta compara resultado, desviación y cumplimiento. En metas positivas, aumentar usa resultado ÷ meta y disminuir usa meta ÷ resultado cuando el denominador permite calcular. Compara con una meta equivalente. Incluye colocación, recuperación, captación, crecimiento, incorporación, rentabilidad, morosidad y eficiencia.
- **Crecimiento, provisiones y migración de mora.** Selecciona observaciones o cortes comparables. Una cartera observada a una fecha no reconstruye por sí sola un período anterior. Identifica capturas faltantes, incoherencias de sucursal o casos sin apertura demostrable. Coteja las provisiones con el mayor y la política del período.
- **Exposición, garantías y captaciones.** Aplica la fecha efectiva de vínculos, tasaciones, grupos y cotitularidad. Comprueba que la atribución conserve los totales por moneda. Para cobertura asegurada, revisa política, perímetro, vigencia, límites y evidencia. Los resultados describen la política parametrizada aplicable.
- **Cobranza, cohortes y recuperaciones.** Distingue actividad del gestor, pago realmente cobrado y atribución aprobada. Comprueba la cohorte original y las correcciones o reversos antes de considerar lograda una meta.
- **Intereses y conciliaciones.** Separa devengo, capitalización, reserva, retención, pago neto y reverso. En conciliación bancaria y de auxiliares verifica moneda, saldo al corte, evidencia y diferencias pendientes. Revisa los reportes 27, 35 y 42.

### Programar entregas

En **Reportes programados** (`/reportes/programados`), elige un lector elegible y un formato. Configura periodicidad, fechas o filtros, sucursales autorizadas, destinatarios y expiración que permita la pantalla. Guarda y revisa el resultado de la ejecución en la bandeja. Cada destinatario recibe su salida dentro de su propio alcance. Abre el enlace privado con tu sesión. Si la persona pierde permisos o el vínculo expira, revisa el resultado en la bandeja. La programación excluye ROS, RTE e investigaciones confidenciales. El catálogo registra **53 lectores programables** en 230, incluidos lectores complementarios. [Cobertura, permisos y dependencias por lector](../../docs/REPORTS_R4_INSTITUTIONAL_CATALOG.md).

## 12. Administración y módulos complementarios

| Área | Dónde entrar | Operación habitual |
| --- | --- | --- |
| Inicio y tareas | `/inicio`, `/operaciones`, `/mis-tareas` | Consulta indicadores, abre pendientes de tu alcance y resuélvelos en el registro de origen. Verifica que la tarea cambió de estado. |
| Usuarios y equipo | `/usuarios` | Invita o crea, asigna perfil, roles y sucursales. Revisa matriz efectiva, histórico y bloqueos antes de quitar acceso. |
| Roles y acceso | `/roles`, `/horarios-acceso`, `/perfil` | Ajusta permisos y jornadas autorizadas de acceso. En Perfil, gestiona seguridad y métodos habilitados de autenticación. No compartas credenciales ni códigos de recuperación. |
| Sucursales | `/configuracion/sucursales` | Consulta y administra sucursales y alcance. Accede a indicadores y metas desde el enlace correspondiente. |
| Documentos | `/documentos`, `/configuracion/plantillas` | Busca por módulo y referencia. Revisa versión y permisos antes de descargar. Para emitir documentos y comprobantes, trabaja desde su origen. |
| Notificaciones y comunicaciones | `/notificaciones`, `/configuracion/comunicaciones` | Revisa el evento, configuración de canal y entrega. Abre el vínculo interno para la acción operativa. No incluyas expedientes restringidos en comunicaciones generales. |
| Empleados y nómina | `/empleados`, `/nomina`, `/nomina/conceptos` | Registra o actualiza la ficha laboral. Configura conceptos aprobados. Prepara el período en la nómina, verifica empleados e importes, tramita decisiones y revisa los comprobantes y su efecto contable según las capacidades habilitadas. |
| Geolocalización | `/configuracion/geolocalizacion` | Consulta o ajusta la configuración autorizada. Verifica el ámbito y el permiso requerido antes de utilizar datos de ubicación. |
| Auditoría | `/auditoria`, `/auditoria/segregacion` | Filtra por fecha, dominio, usuario, sucursal y resultado donde aplique. Abre el evento, sigue el registro y consulta solicitante y aprobador. Mantén las evidencias confidenciales en su dominio. El visor es de lectura. |
| Suscripción | `/suscripcion` | Consulta plan, módulos y estado cuando la modalidad SaaS lo exponga. Si una capacidad no está habilitada, revisa la disponibilidad institucional y el permiso individual. |
| Administración de plataforma | AlgoCrédito Admin | Usa su documentación y sesión independientes. La administración de plataforma no sustituye las aprobaciones de la institución. [Contrato Admin](../../docs/ADMIN_PANEL.md). |

### Crear un acceso para una persona

1. En **Administración → Usuarios** (`/usuarios`), busca por nombre, usuario o correo para evitar altas duplicadas. Pulsa **Agregar usuario**.
2. Introduce nombre, apellido, nombre de usuario y correo. Usa **Generar** para la contraseña temporal cuando corresponda y entrégala por el canal privado aprobado.
3. Selecciona **Rol principal**, **Sucursal principal**, **Función operativa** y **Horario asignado**. Asigna sucursales adicionales solo si la función las requiere. La función de Cajero u Oficial de caja se elige explícitamente.
4. Pulsa **Crear acceso** y abre **Ver detalles**. Comprueba estado, horario, sucursales y permisos. En el primer acceso, el usuario completa el cambio de contraseña y los controles de autenticación que solicite su institución.

### Crear un rol y asignar permisos

1. En **Roles y permisos** (`/roles`), revisa si ya hay un rol apropiado. Abre sus pestañas **Usuarios** y **Permisos** para conocer el impacto de cambiarlo.
2. Pulsa **Nuevo rol**, introduce nombre y descripción, y selecciona permisos por módulo. Separa consulta, registro, aprobación, reverso, exportación y administración. Guarda y revisa el detalle del rol.
3. Para asignarlo desde el usuario, abre **Ver detalles → Roles asignados** y agrega o retira el rol adicional. Para hacerlo desde el rol, abre **Usuarios asignados** y utiliza **Agregar usuarios** si está disponible.
4. Revisa la matriz efectiva y el ámbito de sucursal. Los roles se acumulan. Retirar un rol puede dejar intacto un permiso concedido por otro. Verifica las funciones que requieren otra persona, incluso cuando un rol reúne ambos permisos.

### Cambiar sucursal, función o responsable

1. En la ficha del usuario, abre **Editar usuario** o **Cambiar función operativa**. Comprueba el histórico y el estado de Caja antes de cambiar de sucursal o retirar una función.
2. Si hay un bloqueo por jornada abierta, cuadre, diferencia o efectivo bajo custodia, abre **Ver caja y cuadre** y resuelve el pendiente con su responsable. Confirma la devolución o el traslado de los fondos antes de guardar el cambio.
3. Ajusta sucursal principal, adicionales y función. Revisa que las operaciones históricas conserven la sucursal donde ocurrieron. Ante la salida de alguien, atiende también asignaciones y tareas pendientes antes de desactivar su acceso.
4. Para un cambio formal de propietario, usa **Transferir propiedad** exclusivamente cuando corresponda. Comprueba quién recibirá el rol y revisa el resultado en la ficha y auditoría.

### Horarios, excepciones y recuperación

El restablecimiento administrativo compara los permisos efectivos de todos
los roles del usuario. Si falta autoridad sobre alguno, el usuario puede
recuperar su acceso desde **¿Olvidaste tu contraseña?** si el canal de
recuperación está habilitado. Para cambiar la contraseña propia, usa **Perfil**.

- En **Horarios de acceso**, pulsa **Nuevo horario**, configura los bloques por día y verifica el predeterminado. En **Asignación por usuario**, distingue horario propio de horario predeterminado. Para permitir acceso temporal, abre **Excepciones** del usuario, registra vigencia y motivo, y verifica su expiración.
- En **Editar usuario**, usa **Restablecer** en Contraseña del usuario si estás autorizado. El flujo genera una contraseña temporal e invalida las sesiones anteriores. El restablecimiento de **Autenticación multifactor** exige motivo e invalida el factor, los códigos de recuperación y las sesiones.
- En **Perfil**, el usuario puede cambiar su contraseña, configurar su autenticador, guardar los códigos de recuperación, administrar sus passkeys y revisar **Dispositivos y sesiones activas**. Si identifica una sesión ajena o un equipo perdido, puede cerrar la sesión correspondiente o cerrar las demás según las opciones que ofrece el perfil.
- En **Empresa y políticas**, revisa la política de MFA, duración de sesión y horario predeterminado. Si habilitas **Correo saliente**, realiza la prueba de envío. Si la recuperación por correo no está configurada, usa el procedimiento administrativo autorizado.

### Configurar la empresa y mantener catálogos

| Tarea | Procedimiento |
| --- | --- |
| Agregar sucursal | En **Sucursales**, pulsa **Nueva sucursal**, completa el formulario y guarda. Verifica su estado antes de asignarla a usuarios y operaciones. Para desactivarla, revisa primero los vínculos y pendientes que indica la aplicación. |
| Mantener políticas | En **Empresa y políticas**, abre la sección correspondiente a requisitos de clientes, modalidad operativa, cobros o seguridad. Revisa el cambio con su responsable, guarda y comprueba la regla efectiva antes de operar. |
| Controlar series | En **Numeraciones y secuencias**, revisa la serie, el último número emitido y el siguiente disponible. En series de Caja, revisa también el perfil del cajero. Una reimpresión conserva el número original. |
| Administrar plantillas | En **Plantillas y documentos**, identifica la plantilla y su versión, carga o actualiza el texto autorizado, y verifica el resultado al generar un documento nuevo desde el módulo dueño. Los contratos firmados conservan su versión. |
| Supervisar cambios | En **Auditoría**, verifica actor, fecha, sección y registro afectado. En **Segregación de funciones**, revisa pruebas de quién solicitó, revisó o decidió dentro de los controles disponibles. |

## 13. Diagnóstico y recuperación

| Situación | Qué revisar antes de reintentar |
| --- | --- |
| No aparece el botón | Permiso efectivo, módulo, sucursal, cartera, horario, estado del registro y vigencias. Lee el motivo si la acción aparece deshabilitada. |
| Cliente o cuenta no elegible | Revisión del cliente, afiliación, documento, perfil de riesgo, producto, titular y condición específica del canal. |
| Dinero insuficiente | En Ahorros, saldo disponible después de reservas y mínimos. En Caja, fondos y denominaciones de la jornada o custodia correcta. |
| Está pendiente, pero el usuario espera un saldo | Identifica si es solicitud, reserva, confirmación bancaria, aprobación o acreditación. Busca el comprobante y el estado final. |
| Error al confirmar o pantalla sin respuesta | Consulta historial, comprobante y referencia antes de volver a enviar. Un mismo hecho puede haberse confirmado aunque se haya perdido la respuesta. |
| Diferencia entre reporte y comprobante | Coteja corte, moneda, fecha operativa, sucursal, reversos, filtro, cobertura y alcance del usuario. |
| Período o jornada cerrados | Pide revisión por el flujo autorizado. Evita cambiar la fecha solo para saltar el cierre. |
| Cuadre o cierre bloqueado | Abre Centro operativo, revisa jornadas, traslados, custodias, eventos contables pendientes y diferencias. |
| Exportación denegada | Verifica permiso de descarga y permisos del registro de origen. En un canal restringido consulta designación y vigencia. Para entrega programada comprueba también expiración. |

**Respaldo y recuperación.** Tarea de infraestructura con acceso autorizado. Verifica alertas y el resultado de la última restauración de prueba. El procedimiento de prueba restaura en una base temporal. El de restauración real trabaja sobre el destino especificado y exige autorización explícita.

```bash
deployment/scripts/backup.sh
deployment/scripts/restore.sh --test /var/backups/algocredito/database/<archivo>.dump
```

[Compatibilidad y preparación de bases para 1.6.0](../../docs/RELEASE_1_6_0_DATABASE.md). El historial de comprobantes, asientos y auditoría se consulta desde sus módulos. Para corregir un hecho financiero confirmado, usa la acción de reverso o compensación prevista en el flujo de origen.

## 14. Índice operativo de los 50 reportes

Las rutas abreviadas de la tabla se abren bajo `/reportes/`. Una ruta absoluta señala un visor del módulo de origen. La ficha de consulta y los tres formatos del catálogo respetan los permisos del lector. Los reportes con canal restringido conservan ese canal. Para cada ficha consulta las metodologías, fuentes y límites vigentes en el [catálogo institucional](../../docs/REPORTS_R4_INSTITUTIONAL_CATALOG.md).

| N.º | Reporte y módulo | Vista o ruta |
| --- | --- | --- |
| 1 | Resumen ejecutivo institucional · Gerencia | `operational-summary` |
| 2 | Rentabilidad · Gerencia | `institutional-profitability` |
| 3 | Desempeño por sucursal · Gerencia | `branch-performance`, `portfolio-history-comparison`, `branch-institutional-goals` |
| 4 | Crecimiento institucional · Gerencia | `portfolio-history-comparison`, `portfolio-observation-series`, `collections-monthly`, `savings-balance-history` |
| 5 | Maestro y segmentación · Clientes | `clients` |
| 6 | Cartera consolidada de préstamos · Préstamos | `portfolio` |
| 7 | Cartera por antigüedad de mora · Préstamos | `aging-balance` |
| 8 | PAR30, PAR60 y PAR90 · Préstamos | `portfolio-at-risk`, `portfolio-observation-series` |
| 9 | Desembolsos · Préstamos | `disbursements` |
| 10 | Solicitudes y evaluaciones crediticias · Préstamos | `credit-applications-assessments` |
| 11 | Vencimientos y cuotas proyectadas · Préstamos | `installments`, `collection-projection` |
| 12 | Reestructurados y refinanciados · Préstamos | `loan-workouts` |
| 13 | Provisiones y deterioro · Préstamos | `loan-loss-provisions`, `portfolio-ledger-observations`, `provision-allowance-balance` |
| 14 | Cartera castigada y recuperaciones · Préstamos | `loan-charge-off-recoveries`, `portfolio-ledger-observations`, `cross-loan-recovery` |
| 15 | Exposición y concentración crediticia · Grupos económicos, Créditos y Centro de Reportes | `economic-group-exposure`, `credit-concentration` |
| 16 | Garantías y cobertura · Créditos, Cliente 360° y Centro de Reportes | `credit-guarantees`, `collateral-coverage` |
| 17 | Cartera vencida por cliente · Cobranza | `delinquent-clients` |
| 18 | Cobros y distribución de pagos · Cobranza | `collections-period`, `payments-received` |
| 19 | Efectividad de cobranza · Cobranza | `collection-cohort-effectiveness`, `collection-cohort-reconciliation`, `collection-approved-revisions`, `collection-goal-attainment`, `recorded-collection-attribution`, `cross-loan-recovery` |
| 20 | Productividad por gestor · Cobranza | `portfolio-by-collector`, `recorded-collection-attribution`, `collection-cohort-effectiveness`, `collection-actions-activity`, `cross-loan-recovery` |
| 21 | Promesas y acuerdos de pago · Cobranza | `payment-promises`, `payment-agreements` |
| 22 | Recuperación y migración de mora · Cobranza | `portfolio-arrears-migration`, `collection-cohort-effectiveness`, `loan-charge-off-recoveries`, `cross-loan-recovery` |
| 23 | Cobros automáticos y mandatos · Cobranza | `auto-debit-mandates` |
| 24 | Cartera consolidada de ahorros · Ahorros | `account-balances` |
| 25 | Movimientos de cuentas · Ahorros | `account-movements` |
| 26 | Estado de cuenta individual · Ahorros | Centro → Ahorros → Estados de cuenta emitidos y ficha `/cuentas/:id` |
| 27 | Intereses devengados, capitalizados y pagados · Ahorros | `savings-interest-activity` y ficha `/cuentas/:id` |
| 28 | Concentración de captaciones · Ahorros | `savings-concentration`, `savings-group-concentration`, `savings-insured-coverage` |
| 29 | Cuentas inactivas, restringidas y cerradas · Ahorros | `account-balances` |
| 30 | Apertura y cancelación · Ahorros | `account-lifecycle` |
| 31 | Movimientos diarios · Caja | `cash-movements` |
| 32 | Aperturas, cierres y cuadre · Caja | `cash-session-reconciliation` |
| 33 | Arqueos y diferencias · Caja | `cash-audits` |
| 34 | Movimientos y existencias · Bóveda | `vault-movements` |
| 35 | Conciliación de pagos y bancos · Contabilidad | `payment-reconciliation`, `bank-reconciliation` |
| 36 | Estado de situación financiera · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=BALANCE_SHEET` |
| 37 | Estado de resultados · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=INCOME_STATEMENT` |
| 38 | Estado de flujo de efectivo · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=CASH_FLOW` |
| 39 | Balance de comprobación · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=TRIAL_BALANCE` |
| 40 | Libro diario y mayor general · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=JOURNAL` y `/contabilidad?tab=ESTADOS&estado=GENERAL_LEDGER` |
| 41 | Estado de cambios en el patrimonio · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=EQUITY_CHANGES` |
| 42 | Conciliación de auxiliares · Contabilidad / Control contable | `/contabilidad?tab=CONTROL` |
| 43 | Reporte fiscal y comprobantes · Contabilidad / Gestión fiscal | `/contabilidad?tab=FISCAL&fiscal=registro` |
| 44 | Debida diligencia · Cumplimiento / KYC y KYB | `/cumplimiento/expedientes/:clienteId`, `/cumplimiento/kyb` |
| 45 | Screening, sanciones y PEP · Cumplimiento / Screening | `/cumplimiento/screening` |
| 46 | AML e investigaciones · Cumplimiento / Monitoreo e Investigaciones | `/cumplimiento/monitoreo`, `/cumplimiento/investigaciones` |
| 47 | ROS · Cumplimiento / Reportes regulatorios | `/cumplimiento/reportes-regulatorios` |
| 48 | RTE · Cumplimiento / Reportes regulatorios | `/cumplimiento/reportes-regulatorios` |
| 49 | Programa anual · Cumplimiento / Gobierno | `/cumplimiento/programa-anual?vista=informe` |
| 50 | Auditoría y control interno · Administración / Auditoría | `/auditoria` y `/auditoria/segregacion` |

**Fuentes de revisión del manual:** rutas y plantillas del frontend, contratos de Caja y Cuentas, documentación de Cumplimiento y catálogos R2, R3 y R4. La verificación de esta edición es documental.
