# Catálogo de errores del dominio

Códigos que el backend devuelve al cliente (`{ status, code, message }`) y
códigos que levanta PostgreSQL (`RAISE EXCEPTION ... ERRCODE = 'P0001'`)
cuando una regla se intenta saltar por SQL directo. Los mensajes son los
literales del código fuente en el corte 119; un mismo código puede tener
varios mensajes según el punto en que se detecta.

Convenciones de estado HTTP:

- `403`: quien pide no puede hacerlo (permiso, separación de funciones).
- `404`: el recurso no existe o no es visible para ese tenant/sucursal.
- `409`: el estado actual no admite la operación (máquina de estados,
  trabajo pendiente, módulo apagado, día cerrado).
- `422`: la petición es coherente pero sus datos no cuadran con la realidad
  (sumas, monedas, inventario, sucursal).
- `400`: la petición está mal formada.

Los errores de validación de esquema (`zod`) y los de permisos del router
no se listan aquí.

## Errores de servicio

### Jornadas, movimientos, cobros ligados y desembolsos (`cash.service.ts`, `cash-payment-link.service.ts`, `cash-disbursement.service.ts`, `cash-guards.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `CASH_ADDITIONAL_FUND_REQUIRES_DELIVERY` | 409 | Esta caja está asignada a un cajero. El oficial debe registrar una entrega de fondo con sus denominaciones para que el cajero confirme la recepción. |
| `CASH_ADDITIONAL_FUND_REQUIRES_OFFICER` | 403 | Solo el oficial de caja puede entregar fondos adicionales durante la jornada. |
| `CASH_ADJUSTMENT_DENIED` | 403 | No tienes permiso para registrar ajustes formales. |
| `CASH_ADJUSTMENT_SELF_DENIED` | 403 | No puedes ajustar formalmente la caja de la que eres responsable: lo hace otra persona con permiso. |
| `CASH_CLOSURE_EVIDENCE_INVALID` | 409 | Una evidencia del cierre no existe o pertenece a otra jornada. |
| `CASH_CLOSURE_NOT_FOUND` | 409 | La jornada no tiene una declaración de cierre para cerrar directamente. |
| `CASH_CURRENCY_REQUIRED` | 400 | Indica una moneda válida de tres letras. |
| `CASH_DIFFERENCES_PENDING` | 409 | Existen diferencias pendientes. Resuélvelas o apruébalas como excepción. |
| `CASH_DISBURSEMENT_BRANCH_MISMATCH` | 422 | La caja indicada pertenece a otra sucursal que la del préstamo. |
| `CASH_DISBURSEMENT_CURRENCY_MISMATCH` | 422 | La caja indicada opera en otra moneda que la del préstamo. |
| `CASH_DISBURSEMENT_NOT_RESPONSIBLE` | 403 | Solo quien responde por esa caja puede entregar el efectivo. |
| `CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED` | 409 | La jornada desde la que salió el efectivo ya está cerrada. El reverso del desembolso tiene que registrarse antes de cerrarla. |
| `CASH_DISBURSEMENT_SESSION_REQUIRED` | 409 | Un desembolso en efectivo sale de una caja abierta. Abre tu jornada o indica de qué caja se entrega el dinero. |
| `CASH_EXCEPTION_DENIED` | 403 | No tienes permiso para aprobar diferencias como excepción. |
| `CASH_METHOD_REQUIRED` | 422 | El método Efectivo debe permanecer activo para declarar fondos y cierres. |
| `CASH_MODULE_DISABLED` | 409 | El módulo de Caja está deshabilitado. Registra el cobro como pago manual. |
| `CASH_MOVEMENT_ALREADY_REVERSED` | 409 | Este movimiento ya fue revertido. |
| `CASH_MOVEMENT_EVIDENCE_INVALID` | 409 | Una evidencia del movimiento no existe o pertenece a otra jornada. |
| `CASH_MOVEMENT_NOT_FOUND` | 404 | Movimiento de caja no encontrado. |
| `CASH_MOVEMENT_SOURCE_BOUND` | 409 | Este movimiento pertenece a una operación financiera. Reviértela desde su propio flujo: el reverso del desembolso o de la diferencia. |
| `CASH_OPENING_AMOUNT_NOT_ALLOWED` | 422 | La jornada abre sin fondo. Registra el efectivo con el que arrancas como movimiento de fondo con sus denominaciones. |
| `CASH_OWNER_DIRECT_CLOSE_REQUIRED` | 409 | El propietario cierra su propia jornada directamente; no pasa por revisión. |
| `CASH_REGISTER_ALREADY_ASSIGNED` | 409 | Esta caja ya tiene un cajero activo. Deshabilita la asignación actual antes de reasignar. |
| `CASH_REGISTER_ARCHIVED` | 409 | Una caja archivada no puede modificarse. |
| `CASH_REGISTER_BRANCH_MISMATCH` | 422 | La caja indicada pertenece a otra sucursal. |
| `CASH_REGISTER_HAS_ACTIVE_SESSION` | 409 | Esta caja ya tiene una jornada activa. |
| `CASH_REGISTER_HAS_ACTIVE_SESSIONS` | 409 | Finaliza o resuelve las jornadas pendientes antes de desactivar esta caja. |
| `CASH_REGISTER_HAS_SESSIONS` | 409 | No puedes cambiar la moneda mientras la caja tenga jornadas pendientes. |
| `CASH_REGISTER_NOT_ACTIVE` | 422 | La caja debe estar activa para asignar un cajero. |
| `CASH_REGISTER_NOT_FOUND` | 404 | Caja no encontrada. |
| `CASH_REGISTER_REQUIRES_FUND_DELIVERY` | 409 | Esta caja está asignada a un cajero. Registra primero la entrega del fondo inicial y sus denominaciones para que el cajero confirme la recepción. |
| `CASH_RESPONSIBLE_ASSIGNMENT_DENIED` | 403 | No tienes permiso para abrir una jornada a nombre de otra persona. |
| `CASH_RESPONSIBLE_INVALID` | 422 | El responsable seleccionado no está activo. |
| `CASH_RESPONSIBLE_MUST_MATCH_ASSIGNMENT` | 422 | El cajero indicado no es el responsable de la jornada abierta. |
| `CASH_SELF_APPROVAL_DENIED` | 403 | No puedes aprobar tu propio cierre. |
| `CASH_SELF_REVIEW_DENIED` | 403 | No puedes revisar tu propio cierre. |
| `CASH_SESSION_ACCESS_DENIED` | 403 | No tienes permiso para consultar esta jornada. |
| `CASH_SESSION_ALREADY_SUBMITTED` | 409 | Esta jornada ya fue enviada. |
| `CASH_SESSION_BRANCH_MISMATCH` | 422 | La jornada seleccionada pertenece a otra sucursal. |
| `CASH_SESSION_CLOSED` | 409 | La jornada ya fue enviada o cerrada. El cobro requiere revisión. |
| `CASH_SESSION_CURRENCY_MISMATCH` | 422 | La moneda del pago no coincide con la jornada seleccionada. |
| `CASH_SESSION_DELIVERY_PENDING` | 409 | Existe una entrega o devolución sin confirmar. Resuélvela antes de cerrar la caja. |
| `CASH_SESSION_HANDED_OFF` | 409 | El efectivo de esta jornada ya fue devuelto al oficial: no se reabre. |
| `CASH_SESSION_HANDOFF_IN_PROGRESS` | 409 | Resuelve la entrega o transferencia pendiente antes de reabrir. |
| `CASH_SESSION_TRANSFER_PENDING` | 409 | Completa el traspaso de esta caja antes de continuar. |
| `CASH_SESSION_HANDOFF_PENDING` | 409 | La caja todavía tiene efectivo sin entregar. Traspásalo al oficial y cierra cuando él haya confirmado el recuento. |
| `CASH_SESSION_NOT_APPROVED` | 409 | La jornada debe estar aprobada antes del cierre definitivo. |
| `CASH_SESSION_NOT_FOUND` | 404 | Jornada de caja no encontrada. |
| `CASH_SESSION_NOT_OPEN` | 409 | La caja debe tener una jornada abierta para recibir un fondo adicional. |
| `CASH_SESSION_NOT_OPERABLE` | 409 | Esa jornada de caja ya no admite operaciones. |
| `CASH_SESSION_NOT_REVIEWABLE` | 409 | La jornada no está disponible para decisión. |
| `CASH_SESSION_NOT_SUBMITTED` | 409 | La jornada no está pendiente de revisión. |
| `CASH_SESSION_OPERATION_DENIED` | 403 | Solo el responsable o un revisor autorizado puede operar esta jornada. |
| `CASH_SESSION_REOPEN_DENIED` | 403 | No tienes permiso para reabrir jornadas. |
| `CASH_SESSION_REOPEN_INVALID` | 409 | Esta jornada no puede reabrirse en su estado actual. |
| `CASH_SESSION_RESPONSIBLE_MISMATCH` | 403 | No puedes registrar cobros en la jornada de otra persona. |
| `PAYMENT_CHANNEL_MISMATCH` | 422 | El canal indicado no corresponde al método de pago seleccionado. |
| `PAYMENT_EVIDENCE_REQUIRED` | 400 | Este método de pago requiere una evidencia. |
| `PAYMENT_METHOD_NOT_AVAILABLE` | 422 | El método de pago seleccionado no está disponible. |
| `PAYMENT_METHOD_NOT_FOUND` | 404 | Método de pago no encontrado. |
| `PAYMENT_REFERENCE_REQUIRED` | 400 | Este método de pago requiere una referencia. |

### Bóveda, día de bóveda y custodia del oficial (`cash-vault.service.ts`, `cash-vault-day.service.ts`, `cash-vault-denominations.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `CASH_CUSTODY_ACCESS_DENIED` | 403 | No tienes permiso para consultar esta custodia. |
| `CASH_CUSTODY_ALREADY_OPEN` | 409 | Esta bóveda ya tiene una custodia activa. |
| `CASH_CUSTODY_BRANCH_MISMATCH` | 422 | Tu custodia pertenece a otra sucursal. |
| `CASH_CUSTODY_CASHIERS_PENDING` | 409 | Cierra o resuelve las jornadas de los cajeros antes de cerrar la custodia. |
| `CASH_CUSTODY_CLOSURE_NOT_FOUND` | 409 | La custodia no tiene una declaración de cierre. |
| `CASH_CUSTODY_TRANSFERS_PENDING` | 409 | Resuelve las transferencias pendientes antes de declarar o cerrar la custodia. |
| `CASH_CUSTODY_DELIVERIES_PENDING` | 409 | Existen entregas sin confirmar. Resuélvelas antes de cerrar la custodia. |
| `CASH_CUSTODY_DIFFERENCE_PENDING` | 409 | Existe una diferencia pendiente. Resuélvela o apruébala como excepción. |
| `CASH_CUSTODY_EXCEPTION_DENIED` | 403 | No tienes permiso para aprobar diferencias como excepción. |
| `CASH_CUSTODY_INSUFFICIENT_FUNDS` | 422 | No tienes suficiente efectivo disponible en tu custodia para esta entrega. |
| `CASH_CUSTODY_NOT_APPROVED` | 409 | La custodia debe estar aprobada antes del cierre definitivo. |
| `CASH_CUSTODY_NOT_FOUND` | 404 | Custodia no encontrada. |
| `CASH_CUSTODY_NOT_OPEN` | 409 | Debes abrir tu custodia antes de entregar fondos. |
| `CASH_CUSTODY_NOT_OPERABLE` | 409 | Esta custodia ya fue enviada o cerrada. |
| `CASH_CUSTODY_NOT_REVIEWABLE` | 409 | La custodia no está disponible para decisión. |
| `CASH_CUSTODY_NOT_SUBMITTED` | 409 | La custodia no está pendiente de revisión. |
| `CASH_CUSTODY_OFFICER_ALREADY_OPEN` | 409 | Ya tienes una custodia activa en esta moneda. |
| `CASH_CUSTODY_OPERATION_DENIED` | 403 | Solo el oficial responsable puede enviar este cuadre. |
| `CASH_CUSTODY_OWNER_DIRECT_CLOSE_REQUIRED` | 409 | El propietario cierra su propia custodia directamente. |
| `CASH_CUSTODY_POLICY_MISSING` | 422 | No existe una política de custodia vigente. |
| `CASH_CUSTODY_REOPEN_INVALID` | 409 | Esta custodia no puede reabrirse en su estado actual. |
| `CASH_CUSTODY_SELF_APPROVAL_DENIED` | 403 | No puedes aprobar tu propio cuadre. |
| `CASH_CUSTODY_SELF_REVIEW_DENIED` | 403 | No puedes revisar tu propio cuadre. |
| `CASH_OFFICER_VAULT_ASSIGNMENT_REQUIRED` | 403 | Solo un oficial de caja con asignación activa en esta bóveda puede abrir custodia. |
| `CASH_VAULT_ALREADY_HAS_OFFICER` | 409 | Esta bóveda ya tiene un oficial activo. Retíralo antes de asignar otro. |
| `CASH_VAULT_CARRY_FORWARD_UNRESOLVED` | 409 | El cierre anterior declaró un efectivo distinto del que registra el libro. Resuelve la diferencia de ese cierre antes de abrir el día. |
| `CASH_VAULT_DAY_DENIED` | 403 | No tienes permiso para abrir el día de la bóveda. |
| `CASH_VAULT_DAY_NOT_OPEN` | 409 | Esta bóveda no tiene un día abierto que cerrar. |
| `CASH_VAULT_DAY_STALE` | 409 | Termina el día y la custodia anterior antes de iniciar nuevos fondos en la fecha actual. |
| `CASH_OPERATIONAL_ASSIGNMENT_PENDING` | 409 | Termina la asignación física en Caja antes de cambiar su función operativa en Equipo. |
| `CASH_VAULT_DENOMINATION_INSUFFICIENT` | 422 | La bóveda no tiene suficientes unidades de una de las denominaciones indicadas. |
| `CASH_VAULT_EMPTY` | 422 | La bóveda no tiene saldo disponible para abrir una custodia. |
| `CASH_VAULT_INSUFFICIENT_BALANCE` | 422 | La bóveda de origen no tiene saldo suficiente para esta transferencia. |
| `CASH_VAULT_NOT_FOUND` | 404 | Bóveda no encontrada. |

### Entregas y devoluciones (`cash-fund-delivery.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `CASH_DELIVERY_ACCESS_DENIED` | 403 | No tienes permiso para consultar esta entrega. |
| `CASH_DELIVERY_ALREADY_PENDING` | 409 | Ya existe una entrega pendiente de confirmación para esta caja. |
| `CASH_DELIVERY_CANCEL_DENIED` | 403 | Solo quien registró la entrega puede cancelarla. |
| `CASH_DELIVERY_CONFIRM_DENIED` | 403 | Solo la contraparte de la entrega puede confirmarla. |
| `CASH_DELIVERY_CONFIRM_PERMISSION_DENIED` | 403 | No tienes permiso para confirmar esta entrega. |
| `CASH_DELIVERY_NOT_FOUND` | 404 | Entrega no encontrada. |
| `CASH_DELIVERY_NOT_PENDING` | 409 | Esta entrega ya fue confirmada, rechazada o cancelada. |
| `CASH_FUNDING_REQUIRES_OFFICER` | 403 | No tienes permiso para entregar fondos. |
| `CASH_RETURN_DENIED` | 403 | Solo el cajero responsable puede declarar una devolución. |
| `CASH_RETURN_PERMISSION_DENIED` | 403 | No tienes permiso para declarar una devolución. |

### Traspasos (`cash-transfers.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `CASH_TRANSFER_APPROVAL_REQUIRED` | 409 | Esta transferencia debe aprobarse antes de despacharse. |
| `CASH_TRANSFER_CANCEL_DENIED` | 403 | Solo quien solicitó la transferencia puede cancelarla. |
| `CASH_TRANSFER_CURRENCY_MISMATCH` | 422 | Las sucursales de origen y destino operan en monedas distintas. |
| `CASH_TRANSFER_DISPATCH_DENIED` | 403 | Solo quien entrega el efectivo puede despachar esta transferencia. |
| `CASH_TRANSFER_EXTRAORDINARY_DENIED` | 403 | No tienes permiso para registrar una transferencia extraordinaria. |
| `CASH_TRANSFER_NOT_CANCELLABLE` | 409 | Una transferencia ya despachada no se cancela: debe reversarse. |
| `CASH_TRANSFER_NOT_DISPATCHABLE` | 409 | Esta transferencia no puede despacharse en su estado actual. |
| `CASH_TRANSFER_NOT_FOUND` | 404 | Transferencia no encontrada. |
| `CASH_TRANSFER_NOT_IN_TRANSIT` | 409 | Esta transferencia no está despachada, así que no puede recibirse. |
| `CASH_TRANSFER_NOT_PENDING` | 409 | Esta transferencia ya no está pendiente de aprobación. |
| `CASH_TRANSFER_NOT_RECEIVABLE` | 409 | Solo una transferencia recibida puede conciliarse. |
| `CASH_TRANSFER_NOT_REVERSIBLE` | 409 | Otra operación ya devolvió este traspaso. |
| `CASH_TRANSFER_RECEIPT_DENIED` | 403 | Solo quien recibe el efectivo puede confirmar esta transferencia. |
| `CASH_TRANSFER_REGISTER_REQUIRED` | 422 | Indica la caja involucrada en la transferencia. |
| `CASH_TRANSFER_REGISTER_SCOPE_MISMATCH` | 422 | La caja debe estar activa y corresponder a la sucursal y moneda de la transferencia. |
| `CASH_TRANSFER_SESSION_REQUIRED` | 409 | La caja y el cajero deben tener una jornada válida para el movimiento solicitado. |
| `CASH_TRANSFER_SELF_APPROVAL_DENIED` | 403 | No puedes aprobar una transferencia que tú mismo solicitaste. |

### Arqueos (`cash-audits.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `CASH_AUDIT_ALREADY_SIGNED` | 409 | No participas en este arqueo o ya registraste tu aceptación. |
| `CASH_AUDIT_CANCEL_DENIED` | 403 | Solo quien solicitó el arqueo puede cancelarlo. |
| `CASH_AUDIT_CUSTODIAN_REQUIRED` | 422 | Indica el oficial de caja que se arqueará. |
| `CASH_AUDIT_IN_PROGRESS` | 409 | Hay un arqueo en curso sobre esta caja o bóveda. No se admiten operaciones nuevas hasta que el conteo termine. |
| `CASH_AUDIT_NOT_CANCELLABLE` | 409 | Un arqueo con el conteo ya declarado no se cancela: debe resolverse. |
| `CASH_AUDIT_NOT_DECLARED` | 409 | Solo puede aceptarse un arqueo con el conteo ya declarado. |
| `CASH_AUDIT_NOT_FOUND` | 404 | Arqueo no encontrado. |
| `CASH_AUDIT_NOT_OPEN` | 409 | Este arqueo ya no admite una declaración de conteo. |
| `CASH_AUDIT_REGISTER_REQUIRED` | 422 | Indica la caja que se arqueará. |
| `CASH_AUDIT_SELF_AUDIT_DENIED` | 403 | No puedes arquearte a ti mismo: el supervisor debe ser otra persona. |
| `CASH_AUDIT_SELF_RESOLUTION_DENIED` | 403 | El custodio arqueado no puede resolver su propio arqueo. |

### Expedientes de diferencia (`cash-differences.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `CASH_COMPENSATION_DENOMINATION_REQUIRED` | 422 | Indica con qué denominaciones se registra el compensatorio: el conteo de esta diferencia no permite deducirlo. |
| `CASH_DIFFERENCE_ADDITIONAL_APPROVAL_DENIED` | 403 | La aprobación adicional debe darla alguien distinto del responsable y del revisor. |
| `CASH_DIFFERENCE_ADDITIONAL_APPROVAL_NOT_REQUIRED` | 409 | Esta diferencia no requiere aprobación adicional o ya la tiene. |
| `CASH_DIFFERENCE_ADDITIONAL_APPROVAL_REQUIRED` | 409 | Por su monto, esta diferencia exige una aprobación adicional antes de cerrarse. |
| `CASH_DIFFERENCE_COMPENSATION_REQUIRED` | 409 | Un expediente solo se cierra con su compensatorio registrado. Si todavía no procede, déjalo aprobado o justificado. |
| `CASH_DIFFERENCE_EXPLANATION_DENIED` | 403 | Solo el responsable de la diferencia puede explicarla. |
| `CASH_DIFFERENCE_NOT_CLOSABLE` | 409 | Esta diferencia debe estar justificada, aprobada o rechazada antes de cerrarse. |
| `CASH_DIFFERENCE_NOT_DECIDABLE` | 409 | Esta diferencia no admite una decisión en su estado actual. |
| `CASH_DIFFERENCE_NOT_FOUND` | 404 | Diferencia no encontrada. |
| `CASH_DIFFERENCE_NOT_PENDING` | 409 | Esta diferencia ya no está pendiente de explicación. |
| `CASH_DIFFERENCE_NOT_UNDER_REVIEW` | 409 | Solo una diferencia en revisión puede justificarse. |
| `CASH_DIFFERENCE_OWNER_DIRECT_CLOSURE_NOT_ALLOWED` | 409 | Primero debes explicar la diferencia antes de resolverla y cerrarla. |
| `CASH_DIFFERENCE_SELF_REVIEW_DENIED` | 403 | No puedes revisar ni decidir una diferencia de la que eres responsable. |
| `CASH_DIFFERENCE_SESSION_MISSING` | 409 | La diferencia no está atada a una jornada: no se puede compensar. |
| `CASH_DIFFERENCE_TRANSFER_PENDING` | 409 | El traspaso rechazado tiene que volver a su origen (reverso) antes de cerrar la diferencia. |

### Denominaciones (compartidos por varios servicios)

| Código | HTTP | Significado |
|---|---|---|
| `CASH_DENOMINATION_CURRENCY_MISMATCH` | 422 | Una denominación no corresponde a la moneda de la caja. |
| `CASH_DENOMINATION_INSUFFICIENT_INVENTORY` | 422 | El inventario de la caja no tiene esas unidades para descontar. |
| `CASH_DENOMINATION_INVALID` | 422 | Una denominación indicada no corresponde a la moneda del arqueo. |
| `CASH_DENOMINATION_NOT_FOUND` | 422 | Una denominación indicada no existe. |
| `CASH_DENOMINATION_REQUIRED` | 422 | Indica con qué denominaciones se entrega el efectivo del desembolso. |
| `CASH_DENOMINATION_SUM_MISMATCH` | 422 | La suma de las denominaciones no coincide con el importe del desembolso. |

### Perfiles operativos (`cash-cashiers.service.ts`, `cash-officers.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `BRANCH_NOT_ACTIVE` | 422 | La sucursal destino no está activa. |
| `BRANCH_NOT_FOUND` | 404 | Sucursal no encontrada. |
| `CASH_CASHIER_ALREADY_ASSIGNED` | 409 | Este cajero ya tiene una caja activa en esta moneda. Deshabilita la asignación actual antes de reasignar. |
| `CASH_CASHIER_ASSIGNMENT_ALREADY_ACTIVE` | 409 | Esta asignación ya está activa. |
| `CASH_CASHIER_ASSIGNMENT_ALREADY_INACTIVE` | 409 | Esta asignación ya está inactiva. |
| `CASH_CASHIER_ASSIGNMENT_HAS_ACTIVE_SESSION` | 409 | No puedes modificar al cajero mientras su jornada siga abierta o pendiente de cuadre. |
| `CASH_CASHIER_ASSIGNMENT_HAS_PENDING_DELIVERY` | 409 | No puedes modificar al cajero mientras tenga entregas de fondo sin confirmar. |
| `CASH_CASHIER_ASSIGNMENT_HAS_UNRESOLVED_DIFFERENCE` | 409 | No puedes modificar al cajero mientras tenga diferencias de cuadre sin resolver. |
| `CASH_CASHIER_ASSIGNMENT_NOT_FOUND` | 404 | Asignación de cajero no encontrada. |
| `CASH_CASHIER_ASSIGNMENT_NOT_RECONCILED` | 409 | No puedes retirar al cajero mientras tenga jornadas sin cuadrar. Debe declararse y cerrarse su cuadre antes de sacarlo de Caja. |
| `CASH_CASHIER_BRANCH_MISMATCH` | 422 | El cajero no está asignado a la sucursal de esta caja. |
| `CASH_CASHIER_EFFECTIVE_FROM_PAST` | 422 | La vigencia desde no puede ser anterior a la fecha operativa actual. |
| `CASH_CASHIER_INVALID` | 422 | El cajero seleccionado no está activo. |
| `CASH_CASHIER_NOT_ASSIGNED` | 422 | Esta caja no tiene un cajero habilitado y vigente para arquear. |
| `CASH_CASHIER_PROFILE_ACCESS_DENIED` | 403 | No tienes permiso para consultar este perfil de cajero. |
| `CASH_CASHIER_SELF_ASSIGNMENT_DENIED` | 422 | No puedes asignarte la caja a ti mismo como cajero. |
| `CASH_CASHIER_SEQUENCE_DENIED` | 403 | No tienes permiso para configurar la secuencia de este cajero. |
| `CASH_CASHIER_TRANSFER_CROSS_BRANCH` | 422 | Esta caja pertenece a otra sucursal. Para mover al cajero de sucursal, autorízalo primero en la nueva sucursal desde Usuarios; después podrá asignársele una caja allí. |
| `CASH_CASHIER_TRANSFER_SAME_REGISTER` | 422 | El cajero ya está asignado a esa caja. |
| `CASH_DUALPROFILE_OVERRIDE_DENIED` | 403 | No tienes permiso para autorizar un perfil dual de Cajero y Oficial de caja. |
| `CASH_OFFICER_ALREADY_ASSIGNED` | 409 | Este oficial ya tiene una bóveda activa. Retíralo antes de reasignar. |
| `CASH_OFFICER_ASSIGNMENT_ALREADY_ACTIVE` | 409 | Esta asignación ya está activa. |
| `CASH_OFFICER_ASSIGNMENT_ALREADY_INACTIVE` | 409 | Esta asignación ya está inactiva. |
| `CASH_OFFICER_ASSIGNMENT_HAS_PENDING_CUSTODY` | 409 | No puedes modificar al oficial mientras tenga una custodia sin cerrar. |
| `CASH_OFFICER_ASSIGNMENT_HAS_PENDING_DELIVERY` | 409 | No puedes modificar al oficial mientras tenga entregas sin confirmar. |
| `CASH_OFFICER_ASSIGNMENT_HAS_UNRESOLVED_DIFFERENCE` | 409 | No puedes modificar al oficial mientras tenga diferencias de cuadre sin resolver. |
| `CASH_OFFICER_ASSIGNMENT_NOT_FOUND` | 404 | Asignación de oficial no encontrada. |
| `CASH_OFFICER_BRANCH_MISMATCH` | 422 | El oficial no está asignado a esta sucursal. |
| `CASH_OFFICER_EFFECTIVE_FROM_PAST` | 422 | La vigencia desde no puede ser anterior a la fecha operativa actual. |
| `CASH_OFFICER_INVALID` | 422 | El oficial seleccionado no está activo. |
| `CASH_OFFICER_NOT_ASSIGNED` | 422 | El oficial indicado no administra la bóveda de esta sucursal. |
| `CASH_OFFICER_PROFILE_ACCESS_DENIED` | 403 | No tienes permiso para consultar este perfil de oficial. |
| `CASH_OFFICER_SELF_ASSIGNMENT_DENIED` | 422 | No puedes asignarte la bóveda a ti mismo como oficial. |
| `CASH_SEQUENCE_CANNOT_REWIND` | 422 | El próximo número no puede retroceder: reutilizaría recibos ya emitidos. |

### Límites operativos (`cash-limits.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `CASH_LIMIT_BRANCH_REQUIRED` | 422 | Selecciona una sucursal para consultar sus límites. |
| `CASH_LIMIT_CURRENCY_REQUIRED` | 422 | Indica la moneda para consultar sus límites. |
| `CASH_LIMIT_EFFECTIVE_FROM_PAST` | 422 | La vigencia desde no puede ser anterior a la fecha operativa actual. |
| `CASH_LIMIT_EXCEPTION_ALREADY_DECIDED` | 409 | Esta solicitud ya fue resuelta. |
| `CASH_LIMIT_EXCEPTION_ALREADY_USED` | 409 | Esta excepción ya fue utilizada por otra operación. |
| `CASH_LIMIT_EXCEPTION_CANCEL_DENIED` | 403 | Solo quien solicitó la excepción puede cancelarla. |
| `CASH_LIMIT_EXCEPTION_INVALID` | 409 | La excepción indicada no está aprobada o no corresponde exactamente a esta operación. |
| `CASH_LIMIT_EXCEPTION_NOT_FOUND` | 404 | Solicitud de excepción no encontrada. |
| `CASH_LIMIT_EXCEPTION_SELF_APPROVAL_DENIED` | 403 | No puedes aprobar ni rechazar una excepción que tú mismo solicitaste. |
| `CASH_LIMIT_NOT_CONFIGURED` | 422 | No hay un límite configurado para esta operación: no requiere excepción. |
| `CASH_LIMIT_NOT_EXCEEDED` | 422 | El monto solicitado no excede el límite configurado: no requiere excepción. |
| `CASH_LIMIT_POLICY_ALREADY_INACTIVE` | 409 | Esta política ya está retirada. |
| `CASH_LIMIT_POLICY_NOT_FOUND` | 404 | Política de límite no encontrada. |
| `CASH_LIMIT_SUBJECT_INVALID` | 422 | El usuario indicado para este límite no está activo. |
| `CASH_LIMIT_VIEW_DENIED` | 403 | No tienes permiso para consultar los límites de otro usuario. |

### Contabilidad (`accounting.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `ACCOUNTING_ACCOUNT_INVALID` | 422 | Una de las cuentas no existe en esta empresa. |
| `ACCOUNTING_ACCOUNT_NOT_FOUND` | 404 | Cuenta contable no encontrada. |
| `ACCOUNTING_ENTRY_NOT_FOUND` | 404 | Asiento no encontrado. |
| `ACCOUNTING_EXPORT_EMPTY` | 409 | No hay asientos pendientes de exportar en ese rango. |
| `ACCOUNTING_EXPORT_NOT_FOUND` | 404 | Lote de exportación no encontrado o vacío. |
| `ACCOUNTING_MAPPING_STILL_MISSING` | 409 | Todavía no hay una cuenta configurada para esta combinación de sucursal, tipo y moneda. |
| `ACCOUNTING_PERIOD_ALREADY_CLOSED` | 409 | Este período ya está cerrado. |
| `ACCOUNTING_PERIOD_NOT_CLOSED` | 409 | Este período no está cerrado. |
| `ACCOUNTING_PERIOD_NOT_FOUND` | 404 | Período contable no encontrado. |
| `ACCOUNTING_UNMAPPED_ALREADY_RESOLVED` | 409 | Esta operación ya fue resuelta. |
| `ACCOUNTING_UNMAPPED_NOT_FOUND` | 404 | Operación sin cuenta no encontrada. |
| `ACCOUNTING_PERIOD_CLOSE_BLOCKED` | 409 | El período no puede cerrarse: hay pendientes que resolver primero. (`details.preflight` trae los bloqueadores.) |
| `CASH_DIFFERENCE_CUSTODY_UNKNOWN` | 409 | No se puede identificar la custodia de esta diferencia: el libro del oficial no puede compensarse. |
| `ACCOUNTING_PERIOD_CLOSING` | 409 | Este período está en proceso de cierre. |
| `ACCOUNTING_ROLE_BLOCKED` | 422 | Este rol no admite cuenta todavía (adelantos a empleados: su otorgamiento no está modelado). |
| `ACCOUNTING_ACCOUNT_NOT_FOUND` | 404 | Cuenta contable no encontrada. |
| `ACCOUNTING_ALLOCATION_MISMATCH` (interno, 500) | — | Los componentes de un hecho no cuadran con su importe (débitos = créditos = importe, o solo créditos = importe con medio de cobro). Señala un defecto del módulo de origen, no un dato del usuario. |
| `ACCOUNTING_EVENT_CANCELED` (interno, 500) | — | Se intentó continuar un hecho ya anulado antes de asentarse (121). |

### Cobros y desembolsos (`payment-void.service.ts`, `payment-registration.service.ts`, `financial-operations.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `PAYMENT_NOT_FOUND` | 404 | El cobro no existe en la empresa. |
| `PAYMENT_ALREADY_VOIDED` | 409 | El cobro ya está anulado. |
| `PAYMENT_HAS_LATER_DEPENDENCIES` | 409 | Existe un cobro confirmado posterior sobre el mismo préstamo; solo se anula el último. |
| `PAYMENT_SNAPSHOT_UNAVAILABLE` | 409 | El cobro no conserva la foto del préstamo necesaria para deshacerlo. |
| `CASH_SESSION_REQUIRED` | 409 | La empresa exige jornada de caja para cobrar y quien cobra no tiene privilegio para operar sin ella. |
| `CASH_DENOMINATION_REQUIRED` | 422 | Toda jornada física debe declarar los billetes recibidos, incluso cuando su responsable es OWNER sin cajero asignado (ADR-015). |
| `CASH_SESSION_CLOSED` | 409 | La jornada elegida ya fue enviada o cerrada y la política no admite ajustes posteriores. El cliente lo enseña como «No puedes registrar el pago porque tu jornada de Caja está cerrada» con enlace a la jornada. |
| `LOAN_NOT_ACTIVE` | 409 | El préstamo está pagado o cerrado y no admite nuevos cobros. |
| `INVALID_AMOUNT` | 400 | El importe supera el saldo pendiente o el capital pendiente. El mensaje trae el tope exacto y el cliente lo muestra tal cual (sin entrada de catálogo a propósito). |
| `INVALID_COLLECTOR` | 400 | La persona indicada como cobrador no está activa en la empresa. |
| `NO_PENDING_INSTALLMENTS` | 409 | El préstamo no tiene cuotas pendientes que cobrar. |
| `PRINCIPAL_PREPAYMENTS_DISABLED` | 403 | La política de la empresa no permite abonos directos a capital. |
| `OVERDUE_INSTALLMENT_MUST_BE_COMPLETED` / `PARTIAL_INSTALLMENT_MUST_BE_COMPLETED` | 409 | Antes de abonar a capital hay que completar la cuota vencida o la parcial. |
| `PAYMENT_METHOD_NOT_AVAILABLE`, `PAYMENT_REFERENCE_REQUIRED`, `PAYMENT_EVIDENCE_REQUIRED`, `PAYMENT_CHANNEL_MISMATCH` | 422 | La forma de pago no está activa, exige referencia o evidencia, o el canal no corresponde (`cash-payment-link.service.ts`). |
| `CASH_SESSION_NOT_FOUND`, `CASH_SESSION_BRANCH_MISMATCH`, `CASH_SESSION_CURRENCY_MISMATCH`, `CASH_SESSION_RESPONSIBLE_MISMATCH` | 404 / 422 | La jornada elegida no existe, es de otra sucursal, opera en otra moneda o pertenece a otro cajero. |
| `WORKOUT_INTERNAL` (mensaje «Este desembolso es interno de una reestructuración y no entregó dinero: no se revierte.») | 409 | El desembolso interno de un workout no tiene reverso (121). |
| `PRINCIPAL_EXCEEDS_OUTSTANDING` (`workouts.service.ts`) | 409 | El capital propuesto no puede superar el saldo vivo del préstamo más lo capitalizable, ni ser cero. (`principalOutstanding`, `capitalizable`.) |
| `LOAN_CHARGE_COLLECTION_UNSUPPORTED` (`amortization.service.ts`, desde `loans.service.ts` y `loan-lifecycle.service.ts`) | 422 | Un cargo del producto usa un modo de cobro no soportado (retenido del desembolso o capitalizado). Solo se cobran cargos con la primera cuota. |

Los reversos de desembolso devuelven sus propios códigos de préstamo
(`LOAN_NOT_FOUND`, `LOAN_NOT_ACTIVE`, cobros posteriores) además de los de
caja listados arriba (`CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED`).

### Núcleo contable 120 (`accounting.service.ts`, `accounting-ledger.service.ts`)

| Código | HTTP | Significado |
|---|---|---|
| `ACCOUNTING_ACCOUNT_INACTIVE` | 422 | La cuenta está inactiva: no puede recibir un mapeo ni un rol. |
| `ACCOUNTING_ACCOUNT_NOT_POSTABLE` | 422 | La cuenta no admite líneas. |
| `ACCOUNTING_ACCOUNT_IN_USE` | 409 | La cuenta la usa un mapeo o un rol activo; reasígnalos antes de desactivarla. |
| `ACCOUNTING_EVENT_NOT_FOUND` | 409 | La operación pendiente no tiene hecho contable asociado. |
| `CASH_SESSION_REQUIRED` | 422 | Un cobro en efectivo entra por una jornada abierta (módulo de Caja activo). |

## Errores que levanta la base (`P0001`)

Aparecen cuando un `UPDATE`, `DELETE` o `INSERT` directo con el rol de la
aplicación contradice una guarda. Son la última línea de defensa, no una API.
El texto del error es el propio código. Desde la 122 los códigos
`ACCOUNTING_*` que alcanzan al middleware HTTP (`error.middleware.ts`) se
devuelven como `409 { code, message }` con un mensaje legible y sin detalles
internos; un código contable no listado responde «La contabilidad rechazó la
operación». Los `CASH_*` siguen llegando por su servicio, que los evita antes.

| Código | Objeto | Regla |
|---|---|---|
| `CASH_MOVEMENT_IMMUTABLE` / `CASH_MOVEMENT_CANNOT_BE_DELETED` / `CASH_MOVEMENT_INVALID_TRANSITION` | `trigger cash_movement_guard_113` | Movimiento de caja inmutable; solo `POSTED → REVERSED`. |
| `CASH_MOVEMENT_SOURCE_BOUND` | `trigger cash_movement_source_reversal_118` | Un movimiento con `source_type` no pasa a `REVERSED`. |
| `CASH_VAULT_DAY_CLOSED` / `CASH_OPERATIONAL_DAY_CLOSED` | `function cash_assert_business_day_open_118` (desde `cash_movement_business_day_118`, `cash_fund_delivery_business_day_118`, `cash_vault_movement_business_day_118`) | La fecha está cerrada en bóveda o en el corte operativo. |
| `operational_day_closed_067` (mensaje «La fecha operativa … está cerrada») | `trigger payments_reject_closed_day_067`, `disbursements_reject_closed_day_067` | Cobros y desembolsos sobre fecha cerrada. |
| `CASH_VAULT_MOVEMENT_IMMUTABLE` / `_CANNOT_BE_DELETED` / `_INVALID_TRANSITION` | `trigger cash_vault_movement_guard_113` | Movimiento de bóveda inmutable; solo `POSTED → REVERSED`. |
| `CASH_VAULT_DENOMINATION_SUM_MISMATCH` | `trigger cash_vault_movement_denomination_sum_114` | Las líneas de un movimiento denominado no suman su importe. |
| `CASH_VAULT_DENOMINATION_IMMUTABLE` / `_CANNOT_BE_DELETED` | `trigger cash_vault_denomination_guard_114` | Inventario de bóveda solo inserción. |
| `CASH_DENOMINATION_IMMUTABLE` / `CASH_DENOMINATION_CANNOT_BE_DELETED` | `trigger cash_denomination_movement_guard_118` | Inventario de caja solo inserción. |
| `CASH_OFFICER_DENOMINATION_IMMUTABLE` / `_CANNOT_BE_DELETED` | `trigger cash_officer_denomination_guard_118` | Libro de billetes del oficial solo inserción. |
| `CASH_SESSION_IMMUTABLE` / `CASH_SESSION_OPENING_IMMUTABLE` / `CASH_SESSION_CANNOT_BE_DELETED` | `trigger cash_session_guard_118` | Identidad de la jornada y `opening_amount` (fuera de `PENDING_FUNDING`) inmutables. |
| `CASH_CUSTODY_IMMUTABLE` / `CASH_CUSTODY_CANNOT_BE_DELETED` | `trigger cash_officer_custody_guard_118` | `allocated_amount`, porcentaje, saldo de apertura y fecha inmutables. |
| `CASH_CUSTODY_ALREADY_CLOSED` | `trigger cash_officer_custody_status_guard_119` | Una custodia `CLOSED` no cambia de estado (ADR-007). |
| `CASH_FUND_DELIVERY_IMMUTABLE` / `_ALREADY_CLOSED` / `_INVALID_TRANSITION` / `_CANNOT_BE_DELETED` | `trigger cash_fund_delivery_guard_113` | Entrega inmutable; `PENDING_CONFIRMATION` solo hacia `CONFIRMED`, `REJECTED`, `CANCELLED`. |
| `CASH_CLOSURE_IMMUTABLE` / `CASH_CLOSURE_ALREADY_CLOSED` / `CASH_CLOSURE_CANNOT_BE_DELETED` | `trigger cash_session_closure_guard_113` | Revisión de cierre (`snapshot`, totales) inmutable. |
| `CASH_TRANSFER_IMMUTABLE` / `_INVALID_TRANSITION` / `_ALREADY_CLOSED` | `trigger cash_transfer_guard_060` | Máquina de estados del traspaso. |
| `CASH_TRANSFER_CASHIER_TO_CASHIER_DENIED` | `trigger cash_transfer_no_cashier_to_cashier_060` | Sin traspasos entre cajeros. |
| `CASH_VAULT_DAY_IMMUTABLE` / `_ALREADY_CLOSED` / `_INVALID_TRANSITION` / `_CANNOT_BE_DELETED` | `trigger cash_vault_day_guard_115` | Día de bóveda: apertura inmutable, `CLOSED` terminal. |
| `CASH_VAULT_DAY_COUNT_IMMUTABLE` / `_CANNOT_BE_DELETED` | `trigger cash_vault_day_count_guard_115` | Conteos del día solo inserción. |
| `CASH_DIFFERENCE_IMMUTABLE` / `CASH_DIFFERENCE_ALREADY_CLOSED` | `trigger cash_difference_guard_062` | Expediente: importes y origen inmutables; `CLOSED`/`RESOLVED` terminales. |
| `CASH_DIFFERENCE_CANNOT_BE_DELETED` | `trigger cash_difference_no_delete_062` | Un expediente no se borra. |
| `CASH_DIFFERENCE_EVENT_IMMUTABLE` | `trigger cash_difference_events_immutable_062` | La historia del expediente no se edita. |
| `CASH_AUDIT_IMMUTABLE` / `CASH_AUDIT_COUNT_IMMUTABLE` / `_INVALID_TRANSITION` / `_ALREADY_CLOSED` | `trigger cash_audit_guard_061` | Arqueo: identidad y conteo declarado inmutables; `OPEN → DECLARED/CANCELLED`, `DECLARED → RESOLVED`. |
| `CASH_AUDIT_LINES_IMMUTABLE` | `trigger cash_audit_lines_immutable_061` | Líneas del arqueo solo inserción. |
| `CASH_LIMIT_EXCEPTION_IMMUTABLE` | `trigger cash_limit_exception_guard_057` | Excepción de límite inmutable tras decidirse. |
| `LOAN_DISBURSEMENT_CASH_MOVEMENT_MISSING` / `_MISMATCH` | `trigger loan_disbursement_cash_complete_116` (diferido) | Desembolso `CASH` confirmado sin su movimiento o con uno que no coincide. |
| `ACCOUNTING_ENTRY_IMMUTABLE` / `_ALREADY_REVERSED` / `_ALREADY_EXPORTED` | `trigger accounting_entry_guard_063` | Asiento inmutable; un solo reverso; no cambia de lote exportado. |
| `ACCOUNTING_ENTRY_CANNOT_BE_DELETED` | `trigger accounting_entry_no_delete_063` | Un asiento no se borra. |
| `ACCOUNTING_LINE_IMMUTABLE` | `trigger accounting_line_no_update_063`, `accounting_line_no_delete_063` | Líneas del asiento inmutables. |
| `ACCOUNTING_ENTRY_REQUIRES_EXACTLY_TWO_LINES` / `_NOT_BALANCED` / `_AMOUNT_MISMATCH` / `ACCOUNTING_CHECKPOINT_CANNOT_HAVE_LINES` | `trigger accounting_entry_balanced_063` | Partida doble exacta por el importe; checkpoint sin líneas. |
| `ACCOUNTING_PERIOD_CLOSED` | `trigger accounting_entry_period_open_063` | No se asienta en período cerrado. |
| `ACCOUNTING_ENTRY_REQUIRES_LINES` / `_NOT_BALANCED` / `_AMOUNT_MISMATCH` / `ACCOUNTING_CHECKPOINT_CANNOT_HAVE_LINES` | `trigger accounting_entry_balanced_120` (líneas y asiento, diferido) | Mínimo dos líneas, débitos = créditos = importe; checkpoint sin líneas. Sustituye a la guarda 063 de exactamente dos líneas. |
| `ACCOUNTING_ENTRY_REVERSAL_REQUIRED` | `trigger accounting_entry_reversal_guard_120` | Un asiento solo pasa a REVERSED con su reverso POSTED enlazado. |
| `ACCOUNTING_ACCOUNT_INACTIVE` / `_NOT_POSTABLE` / `_INVALID` / `ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED` | `trigger accounting_line_guard_121` (sustituye a `_120`) | Líneas solo sobre cuentas activas y posteables; una cuenta controlada por caja, cartera o banco solo la mueven los hechos de su subledger (la cartera admite también `loan_workout`, 121). |
| `ACCOUNTING_ACCOUNT_HISTORY_LOCKED` / `_IN_USE` / `_CANNOT_BE_DELETED` / `_IMMUTABLE` | `trigger accounting_account_guard_120` | Cuenta con historia: código, tipo, naturaleza y control fijos; usada por mapeo o rol: no se desactiva; no se borra. |
| `ACCOUNTING_ACCOUNT_INACTIVE` / `_NOT_POSTABLE` | `trigger accounting_mapping_account_guard_120`, `accounting_role_account_guard_120` | Un mapeo o un rol nuevo no apunta a cuentas inactivas o no posteables. |
| `ACCOUNTING_EVENT_IMMUTABLE` / `_INVALID_TRANSITION` / `_CANNOT_BE_DELETED` | `trigger accounting_event_guard_121` (sustituye a `_120`) | El hecho contable no cambia de identidad ni retrocede de estado; `CANCELED` y `NO_GL_EFFECT` (121) son terminales; no se borra. |
| `ACCOUNTING_COMPONENT_IMMUTABLE` / `_CANNOT_BE_DELETED` | `trigger accounting_component_guard_120` | El reparto guardado del hecho no se edita. |
| `accounting_entry_source_valid_121`, `accounting_event_source_valid_121`, `accounting_entry_event_required_120`, `accounting_entry_reversal_shape_120`, `accounting_event_shape_121`, `accounting_event_status_valid_121`, `accounting_event_amount_valid_121`, `accounting_component_valid_121`, `accounting_role_code_valid_121`, `accounting_unmapped_status_valid_121`, `accounting_unmapped_resolved_fields_121` (`23514`) | `CHECK` | Origen formal obligatorio (incluye `loan_workout`, `payroll_period`); todo POSTING con hecho; forma de REVERSED y de cada estado del hecho (`NO_GL_EFFECT` con importe 0 y sin asiento; `CANCELED` sin asiento); vocabulario de componentes, roles y estados de la cola. |
| `loan_disbursements_origin_valid_121`, `loan_disbursements_origin_shape_121`, `loan_disbursements_method_valid_121` (`23514`) | `CHECK` | Origen del desembolso real o interno de workout; el interno es `INTERNAL` y no lleva caja; el real nunca es `INTERNAL`. |
| `ACCOUNTING_PERIOD_WORKFLOW_REQUIRED` / `_INVALID_TRANSITION` / `_REOPEN_REASON_REQUIRED` / `_IMMUTABLE` / `_CANNOT_BE_DELETED` | `trigger accounting_period_guard_122` | El estado de un período solo cambia por `accounting_period_transition_122` (actor y motivo); `CLOSED → OPEN` no existe; reabrir exige motivo; fechas y rastro inmutables. |
| `ACCOUNTING_PERIOD_REASON_REQUIRED` / `ACCOUNTING_PERIOD_NOT_FOUND` | `function accounting_period_transition_122` | Toda transición lleva motivo (≥ 3) sobre un período existente. |
| `ACCOUNTING_PERIOD_TRANSITION_IMMUTABLE` | `trigger accounting_period_transition_guard_122` | El rastro de transiciones no se edita ni se borra. |
| `ACCOUNTING_PERIOD_CLOSED` | `trigger accounting_entry_period_open_122` (sustituye a `_063`) | Un asiento solo entra en un período OPEN o REOPENED. |
| `accounting_period_status_valid_122`, `accounting_period_shape_122`, `accounting_period_transition_reason_122`, `accounting_line_branch_fk_122` (`23514`/`23503`) | `CHECK` / `FK` | Estados y forma del período; motivo de la transición; toda línea apunta a una sucursal de su empresa. |
| `accounting_entry_one_per_event_120`, `accounting_event_one_entry_120`, `accounting_event_one_reversal_120`, `accounting_role_one_active_120` (`23505`) | `UNIQUE` | Un asiento por hecho, un reverso por hecho, un rol activo por combinación. |
| `ACCOUNTING_PERIOD_WORKFLOW_REQUIRED` / `_INVALID_TRANSITION` / `_REOPEN_REASON_REQUIRED` / `_IMMUTABLE` / `_CANNOT_BE_DELETED` | `trigger accounting_period_guard_124` (sustituye a `_122`) | El estado de un período solo cambia dentro de `accounting_period_transition_124`, detectada por la pila de llamadas (ningún GUC del runtime es autoridad); `CLOSED → OPEN` no existe; reabrir exige motivo; fechas y rastro inmutables. |
| `ACCOUNTING_PERIOD_WORKFLOW_REQUIRED` | `function accounting_period_transition_124` (interna, SECURITY DEFINER) | Solo la invocan `accounting_period_close_124` y `accounting_period_reopen_124`; una función homónima en `pg_temp` no cuenta; en producción el runtime no tiene EXECUTE sobre ella. |
| `ACCOUNTING_PERIOD_ALREADY_CLOSED` / `_CLOSING` / `_NOT_CLOSED` / `_REASON_REQUIRED` / `_REOPEN_REASON_REQUIRED` / `_NOT_FOUND` | `function accounting_period_close_124`, `accounting_period_reopen_124` | El cierre formal calcula sus bloqueadores (`accounting_period_blockers_124`, toda la empresa) y solo sin ellos pasa por CLOSING a CLOSED; la reapertura exige CLOSED y motivo. Con bloqueadores no cambia nada y los devuelve. |
| `ACCOUNTING_PERIOD_WORKFLOW_REQUIRED` / `ACCOUNTING_PERIOD_TRANSITION_IMMUTABLE` | `trigger accounting_period_transition_guard_124` (sustituye a `_122`) | El rastro solo lo escribe la transición formal; no se edita ni se borra. |
| `ACCOUNTING_SOURCE_NOT_FOUND` | `trigger accounting_event_insert_guard_124`, `accounting_entry_insert_guard_124` | Todo hecho contable y todo asiento prueban su hecho de negocio (`accounting_source_exists_124` por `source_type`). |
| `ACCOUNTING_PERIOD_CLOSED` | `trigger accounting_event_insert_guard_124` (hecho) y `accounting_entry_insert_guard_124` (asiento; sustituye a `_122`) | Un hecho nuevo toma la fila del período de su fecha y solo entra si está OPEN o REOPENED, aunque fuera a quedar UNMAPPED; un asiento solo entra en un período OPEN o REOPENED. |
| `ACCOUNTING_ENTRY_PERIOD_MISMATCH` / `ACCOUNTING_ENTRY_REVERSAL_INVALID` / `ACCOUNTING_ENTRY_IMMUTABLE` | `trigger accounting_entry_insert_guard_124` | La fecha operativa pertenece a su período; un reverso nace enlazado a un original POSTED del mismo importe y a un hecho de reverso del hecho original; un asiento nace POSTED y sin reverso. |
| `ACCOUNTING_ENTRY_IMMUTABLE` / `ACCOUNTING_ENTRY_REVERSAL_REQUIRED` | `trigger accounting_entry_update_guard_124` | `created_at`, `event_id` y `reversal_of_entry_id` no cambian; el estado y `reversed_by_entry_id` solo dentro de `accounting_entry_mark_reversed_124`. |
| `ACCOUNTING_ENTRY_NOT_FOUND` / `_ALREADY_REVERSED` / `_REVERSAL_REQUIRED` | `function accounting_entry_mark_reversed_124` | El reverso formal: original POSTED, reverso POSTED enlazado y del mismo importe. |
| `ACCOUNTING_COMPONENT_IMMUTABLE` | `trigger accounting_component_insert_guard_124` | El reparto solo se escribe mientras el hecho está PENDING, UNMAPPED o READY. |
| `ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED` | `trigger accounting_event_insert_guard_124` (127) | La reclasificación de los cobros anteriores a la 120 es un hecho histórico: solo la escribió su migración. |
| *(violación de unicidad)* `accounting_event_one_live_per_source_127` / `_one_reclassification_per_source_127` | índices únicos parciales (127) | Un hecho de negocio tiene un solo hecho contable vivo; otra `idempotency_key` no abre una segunda vía. |
| *(violación de unicidad)* `accounting_event_one_live_per_source_128` | índice único parcial por tramo (128) | Sustituye a los dos de la 127: un hecho contable vivo por tramo (el hecho, su reclasificación histórica, el despacho y la recepción de un traspaso). |
| `CASH_LEGACY_NOTHING_TO_REGULARIZE` | `postLegacyCashRegularization` (128) | Esa sucursal y moneda no tienen efectivo de cobros sin jornada que reconocer. |
| `CASH_LEGACY_ALREADY_REGULARIZED` | `postLegacyCashRegularization` (128) | El efectivo histórico de esa custodia ya se reconoció: el trámite no se repite. |
| `CASH_LEGACY_OVER_REGULARIZED` | `postLegacyCashRegularization` (128) | Hay reconocido más de lo que los cobros explican: hay que revisarlo a mano. |
| `CASH_LEGACY_AMOUNT_MISMATCH` | `postLegacyCashRegularization` (128) | El importe enviado no es el pendiente: el trámite es explícito, no discrecional. |
| `CASH_LEGACY_REGULARIZATION_IMMUTABLE` / `_CANNOT_BE_DELETED` | `trigger cash_legacy_regularization_guard_128` | El expediente del saldo histórico no se edita ni se borra; corregirlo es otra fila. |
| `CASH_TRANSFER_TYPE_UNSUPPORTED` | `receiveTransfer` (128) | Ese tipo de traspaso no tiene definidas sus custodias de origen y destino. |
| `ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED` | `trigger accounting_event_insert_guard_124` (129) | El tramo pedido no corresponde al estado del traspaso: el despacho exige haber salido y la recepción, haber entrado con su despacho contabilizado. |
| `CASH_LEGACY_NOTHING_TO_REGULARIZE` / `_ALREADY_REGULARIZED` / `_OVER_REGULARIZED` / `_AMOUNT_MISMATCH` | `trigger cash_legacy_regularization_insert_guard_129` | Desde la 129 los comprueba también PostgreSQL: el importe sale de `cash_legacy_pending_129`, no del cliente. |
| *(violación de unicidad)* `accounting_event_one_live_per_source_129` | índice único parcial por tramo (129) | Sustituye al de la 128: además de un hecho vivo por tramo, un hecho cancelado deja libre su cupo. |
| `ACCOUNTING_TRANSFER_EVIDENCE_MISSING` | `trigger accounting_event_insert_guard_124` (130) | El despacho no tiene registrada la salida física de efectivo de la custodia de origen: sin ella no se contabiliza. |
| *(violación de unicidad)* `cash_vault_movement_one_per_transfer_leg_130` | índice único parcial (130) | Un traspaso tiene como mucho una salida y una entrada de bóveda: la salida que lo respalda no se repite ni se sustituye. |
| `CASH_VAULT_MOVEMENT_BACKS_POSTED_DISPATCH` | `trigger cash_vault_movement_guard_113` (131) | La salida que respalda un despacho contabilizado no se anula por su cuenta: deshacer el traspaso es el trámite formal. |
| `CASH_VAULT_MOVEMENT_TRANSFER_NOT_FOUND` / `_TRANSFER_MISMATCH` | `trigger cash_vault_movement_transfer_link_131` | Un movimiento que dice venir de un traspaso tiene que ser de ese traspaso: su bóveda, su sucursal, su moneda y el sentido que corresponde. |
| `ACCOUNTING_EVENT_ENTRY_MISMATCH` / `_POSTED_WITHOUT_ENTRY` / `_CANCELED_WITH_ENTRY` | `constraint trigger zz_accounting_*_pairing_131` (diferido) | Al COMMIT, un hecho contable y su asiento se reconocen por los dos lados; un hecho anulado no conserva un asiento vivo. |
| `ACCOUNTING_ENTRY_EVENT_NOT_FOUND` | `constraint trigger zz_accounting_entry_event_pairing_131` | El asiento dice pertenecer a un hecho contable que no existe. |
| `MIGRATION_131_PRECONDITIONS_NOT_MET` | migración 131 | Hay datos que violan las invariantes nuevas: la migración aborta con el detalle y no repara nada. |
| *(violación de CHECK)* `cash_vault_movement_transfer_source_131`, `payments_cash_link_session_131`, `payments_cash_link_direct_131` | CHECK (131) | Un movimiento de traspaso nombra su traspaso; un cobro con jornada la tiene y uno sin jornada no apunta a ninguna. |
| `ACCOUNTING_CONFIGURATION_IMMUTABLE` / `_CANNOT_BE_DELETED` | `trigger accounting_configuration_guard_124` (roles y mapeos) | Una fila de configuración solo pasa de ACTIVE a INACTIVE con actor y momento; un cambio es una fila nueva; no se borra. |
| `accounting_event_source_valid_124`, `accounting_entry_source_valid_124`, `accounting_event_operation_valid_124`, `accounting_entry_operation_valid_124`, `cash_officer_denomination_source_124`, `cash_difference_custody_fk_124` (`23514`/`23503`) | `CHECK` / `FK` | Vocabulario con `loan_branch_transfer`, `LOAN_BRANCH_TRANSFER` y `LOAN_PAYMENT_RECLASSIFICATION`; compensatorio de diferencia en el libro del oficial; el expediente de custodia apunta a su custodia. |

Los `CHECK` y `UNIQUE` (por ejemplo `cash_sessions_one_active_register_048`
o `accounting_journal_entries_tenant_id_idempotency_key_key`) fallan con los
`SQLSTATE` estándar `23514` y `23505`; el servicio los evita antes con los
códigos de la sección anterior o los absorbe (`ON CONFLICT`) para la
idempotencia.

## Cómo llegan al cliente (contrato transversal)

Todo error del backend se entrega como `{ code, message, details? }`:

- Un error controlado de servicio conserva su `code` y su mensaje; cuando la
  regla tiene pendientes concretos los manda en `details` con contadores
  con nombre (`openSessions`, `pendingDeliveries`, `pendingTransfers`,
  `openDifferences`, `openCustodies`), y el cliente los enumera.
- Una guarda de PostgreSQL (`RAISE EXCEPTION 'CÓDIGO'`, `P0001`) se traduce
  por `src/core/http/database-guard-catalog.ts` a un 409 con el mismo
  contrato. La prueba `test/error-catalog.test.ts` exige que cada código que
  las migraciones pueden levantar tenga mensaje legible.
- Un permiso denegado por el router responde `PERMISSION_DENIED` con
  `details.permissions`; el cliente solo enseña el permiso a quien
  administra roles.

El cliente (`src/app/shared/utils/error-catalog.ts`) mapea cada código a su
mensaje, un título cuando merece bloque, la lista de pendientes y la acción
que lleva a resolverlo; nunca muestra el texto crudo de PostgreSQL ni un
código sin traducción.
