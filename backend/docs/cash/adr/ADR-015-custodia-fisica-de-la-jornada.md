# ADR-015 — La custodia física corresponde al responsable de la jornada

- Estado: vigente P0-4.1, validado Financial E2E31/31 y PostgreSQL493/493.
  Schema145 sin migración.
- Sustituye únicamente la excepción de cobros sin billetes de ADR-002 §5;
  conserva la cadena de custodia, roles, métodos y controles contables.

## Evidencia y decisión

ADR-002 reconoce que el propietario puede operar una caja sin cajero
asignado. `cash.service.openSession` permite esa jornada en cero y valida
su responsable activo. `addMovement` ya registra denominaciones para
`session.responsible_user_id`; no deriva custodia de permisos. La identidad
del responsable de sesión es inmutable y las líneas llevan esa jornada.

F04-03 demuestra que omitir billetes en cobros individuales contradice la
reconciliación física y la guarda SQL de cierre. Se aplica opción B: el
responsable existente custodia la gaveta, con o sin nombramiento de cajero.
Todo ingreso/salida física debe declarar denominaciones reales, validar
importe y disponibilidad y escribir en el mismo libro existente bajo lock
de sesión. Cobro sin desglose se rechaza antes de persistir el hecho.
La asignación mantiene sus funciones de habilitación/secuencias/entregas;
no se crea una asignación, función operativa o billete implícito.

El cuadre deriva el conteo declarado de líneas; declarado0 admite líneas
vacías, conservando diferencias explícitas. Un importe manual nunca acredita
inventario. Accounting no cambia; tampoco TRANSFER/BANK ni métodos directos
cuando el módulo físico está apagado. Historia nominal permanece reportada
como inconsistente, sin reparación automática. Reversos compensan las
líneas originales y los snapshots históricos no se reescriben.

Pruebas/evidencia y estado final se mantienen en el informe canónico
[P0-4](../../FINANCIAL_CORE_P0_4_AUDIT.md); esta ADR no es otra auditoría.
