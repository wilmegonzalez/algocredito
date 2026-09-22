# Manual operativo de AlgoCredito

Para quien usa el sistema todos los días y para quien lo administra. Describe
lo que la aplicación hace hoy, con los nombres que aparecen en pantalla.

AlgoCredito opera en República Dominicana: español, pesos dominicanos (RD$),
formato `es-DO`. **La fecha operativa la fija el servidor**, no el navegador:
cambiar la hora de tu computadora no cambia la fecha de un pago.

---

## 1. Configuración inicial

Ve a **Puesta en marcha** (`/puesta-en-marcha`). La pantalla lista lo que falta
y no deja sellar la configuración mientras queden pendientes obligatorios.

Antes de operar hacen falta:

1. **Datos de la empresa** — Empresa y políticas. RNC o cédula reales; el
   sistema los valida contra el dígito verificador de la DGII o la JCE.
2. **Al menos un producto de préstamo** — montos, tasa, plazos y frecuencias.
3. **Política de aprobación** — si los préstamos y clientes necesitan
   aprobación, y cuántas.
4. **Modalidad operativa** — con Caja o solo con Pagos manuales (§7).
5. **Textos legales del contrato** — AlgoCredito **no trae ninguno**. Los
   redacta o aprueba la empresa.

### Correo (opcional)

Sin SMTP el sistema funciona con normalidad: no intenta enviar nada, no encola
correos ni genera reintentos. El correo se usa solo para seguridad —
recuperación de contraseña, MFA, bloqueo de cuenta — nunca para avisar de cada
pago.

Si lo activas, se exige una prueba de envío correcta antes de contar como
configurado. Sin SMTP, la recuperación de cuentas es administrativa: el
propietario restablece la contraseña desde **Usuarios**, y él mismo se recupera
con sus códigos de respaldo de MFA.

---

## 2. Usuarios, roles y sucursales

Todo se administra desde **Seguridad → Usuarios → Editar usuario**. El formulario
separa cinco cosas que no deben confundirse:

### Perfil operativo ≠ roles

| | Qué decide | Valores |
| --- | --- | --- |
| **Perfil operativo** | Cómo participa en Caja | General, Cajero, Oficial de caja |
| **Roles** | Qué acciones puede realizar | Los que defina la empresa |

Son independientes. **Cambiar un rol no cambia el perfil operativo, y
viceversa.** Tener permisos de Caja no convierte a nadie en cajero: hace falta
asignarle el perfil explícitamente.

Un usuario puede tener **varios roles a la vez** — por ejemplo Cajero y
Servicio al cliente, o Administrador y Auditor. Los permisos efectivos son la
unión de todos.

### Sucursales

Cada usuario tiene **una sucursal principal** y **cero o más adicionales**.
Desde la misma pantalla se elige la principal, se marcan las adicionales y se
retiran las que ya no aplican.

Retirar una sucursal **no borra nada**: las operaciones registradas allí
conservan su sucursal original. El historial de asignaciones queda visible en
la misma ficha.

Si un cambio queda bloqueado, el sistema dice exactamente qué falta — una
jornada abierta, un cuadre pendiente, fondos bajo custodia — y la fila del
usuario enlaza a **Ver caja y cuadre** para resolverlo sin buscarlo.

### Matriz de acceso efectivo

`Usuarios → Editar usuario → matriz de acceso` responde "¿qué puede hacer esta
persona y por qué?". Separa **quién le concede** cada permiso de **qué se lo
impide** (cuenta inactiva, sin sucursal, MFA pendiente, fuera de horario).

Solo explica. No permite actuar en nombre de nadie.

---

## 3. Clientes

**Clientes → Nuevo cliente.** Los campos obligatorios los decide la política de
la empresa.

La cédula se valida con el dígito verificador (11 dígitos, Luhn) y el teléfono
con las áreas dominicanas (809, 829, 849).

Si la política exige aprobación, el cliente nace en **Pendiente de aprobación**
y no puede recibir préstamos hasta que alguien con permiso lo apruebe. Se puede
rechazar o devolver para corrección, siempre explicando por qué.

Desde la ficha del cliente hay **acciones rápidas**: crear préstamo, registrar
pago, ver préstamos, registrar promesa, ver garantías y ver auditoría. Una
acción que ahora no se puede hacer aparece deshabilitada **con su motivo**.

---

## 4. Préstamos

### Crear y aprobar

**Préstamos → Nuevo préstamo.** Se elige cliente y producto; el producto define
los límites y la tasa, y queda **congelado** en el préstamo: cambiar el
producto después no altera los préstamos ya creados.

El recorrido es:

```text
Borrador → Pendiente de aprobación → Aprobado, faltan documentos
        → Listo para desembolsar → Desembolsado → Activo → Pagado
```

No se puede saltar pasos ni retroceder: un préstamo desembolsado **nunca**
vuelve a borrador.

### Contrato

Se genera desde la ficha del préstamo y se registra su firma indicando quién
firmó, cómo y cuándo. Un contrato firmado **no vuelve a ser editable**: si hay
que cambiarlo, se emite una versión nueva y la anterior queda como sustituida,
íntegra.

### Desembolso

Exige que el contrato esté firmado y los documentos exigidos cargados. Lleva
clave de idempotencia: pulsar dos veces **no desembolsa dos veces**.

Un desembolso confirmado no vuelve a pendiente. Si fue un error, se revierte —
con motivo, reautenticación y un movimiento compensatorio que deja el original
intacto.

### Amortización

Se genera al desembolsar y se consulta desde la ficha. No se edita a mano.

---

## 5. Pagos manuales

**Pagos → Registrar pago.** Funcionan **siempre**, con o sin el módulo de Caja,
y no exigen cajero, oficial, bóveda, jornada, denominaciones ni cuadre.

Se elige cliente y préstamo, se indica monto, método y referencia, y el sistema
distribuye entre capital, interés, mora y cargos según la política. El recibo se
emite en el momento.

También admite **abonos a capital**, **pagos parciales** y **liquidación
anticipada** desde las acciones rápidas de la ficha del préstamo.

### Anular un pago

Un pago confirmado **no se edita ni se elimina**. Se anula, con motivo, y eso
genera un reverso compensatorio. El pago original y su recibo se conservan: son
la prueba de lo que ocurrió.

### Reimpresión de recibos

El recibo se guarda tal como se emitió. Una copia posterior sale marcada como
**REIMPRESIÓN**, conserva el número original, no genera ningún movimiento nuevo
y queda auditada con quién la pidió y cuándo.

---

## 6. Mora, cobranza y promesas

**Mora y cobranza** lista las cuotas vencidas por antigüedad. Desde ahí se
registran gestiones y **promesas de pago** con monto y fecha.

Una promesa incumplida aparece en el centro operativo y en la cartera.

---

## 7. Caja (opcional)

Una empresa de una o dos personas **no necesita este módulo**. Se activa desde
Empresa y políticas → Modalidad operativa. Apagado, no hay bóveda, ni oficial,
ni cajero, ni jornadas: solo Pagos manuales.

Encendido, el flujo es:

1. **El oficial entrega el fondo inicial** al cajero, con denominaciones y
   doble confirmación.
2. **El cajero opera** su jornada: cobra, registra movimientos.
3. **El cajero cierra**: cuenta el efectivo, declara denominaciones, ve el
   esperado y la diferencia, y envía el cuadre.
4. **El oficial revisa** y aprueba o rechaza. Rechazado, el cajero corrige y
   reenvía.
5. **Se cierra la jornada.**

No hace falta crear "Caja-1" ni "Caja-2": **la caja la administra el sistema**,
una por sucursal. El cajero se asigna a una sucursal, no a una caja.

### Secuencias del cajero

Cada cajero tiene **dos secuencias independientes**: ingresos y egresos. Se
configuran en **Seguridad → Usuarios → Editar usuario → Perfil operativo**, no
desde el módulo de Caja.

Los números los asigna el servidor y son a prueba de concurrencia: dos cobros
simultáneos nunca reciben el mismo. **El próximo número solo puede
adelantarse** — retroceder reemitiría recibos ya entregados, y el sistema lo
impide.

### Retirar a un cajero o a un oficial

Desde la misma pantalla, en una sola acción confirmada. Antes se valida que no
queden jornadas abiertas, fondos bajo custodia, cuadres pendientes ni
diferencias sin resolver. Si algo falta, el mensaje dice **qué** y **dónde**.

Nada se borra: sesiones, movimientos, recibos, cuadres, secuencias e historial
se conservan.

---

## 8. Cierre de la fecha operativa

**Centro operativo → Fecha operativa.** Muestra lo ocurrido en el día — pagos,
cobrado, reversos, desembolsos, jornadas — y lo que impide cerrarlo.

**No exige usar Caja.** Una empresa con solo Pagos manuales ve sus bloqueos de
Caja en cero y cierra con normalidad.

Cerrada la fecha, **ninguna operación nueva puede llevar esa fecha**. Lo ya
registrado no se toca, y las consultas y reportes siguen funcionando.

Reabrir exige un permiso aparte, un motivo de al menos 10 caracteres y queda
auditado.

---

## 9. Centro operativo

`/operaciones` reúne lo que le queda por hacer a quien ha iniciado sesión:
clientes y préstamos por aprobar, documentos faltantes, préstamos listos para
desembolsar, cuotas vencidas y próximas, promesas, jornadas abiertas, cuadres
por revisar, diferencias e inconsistencias.

Cada tarea lleva directamente a su registro. Solo aparece lo que el usuario
puede ver: sus sucursales, sus permisos.

También muestra las **alertas operativas** (respaldos, jornadas olvidadas,
trabajos fallidos) y los **trabajos en segundo plano**.

---

## 10. Conciliación financiera

**Centro operativo → Conciliación.** Pulsa *Ejecutar detección* y el sistema
compara lo que afirma cada módulo: amortización contra total del préstamo,
pagos contra su distribución, recibos contra pagos, desembolsos contra
préstamos activos.

**Detectar no corrige nada.** Lo que se encuentra se registra para que alguien
lo revise. Un importe confirmado solo se arregla con un reverso o un movimiento
compensatorio, y al marcar el hallazgo como resuelto hay que indicar cuál.

Un hallazgo no se borra nunca: es la prueba de que algo se detectó.

---

## 11. Exportaciones

Desde las pantallas correspondientes, según permisos: clientes, préstamos,
pagos, cuotas vencidas, promesas, desembolsos, usuarios e inconsistencias.

Salen en CSV, respetan los filtros, la empresa y las sucursales autorizadas, y
**quedan auditadas**.

Los datos personales — cédula, teléfono, correo — salen **enmascarados** salvo
que el usuario tenga el permiso específico para exportarlos completos.

Si el resultado excede el tope, el archivo lo dice en su última línea; nunca
entrega un recorte en silencio.

---

## 12. Respaldos y recuperación

```bash
# Respaldo completo. Lo ejecuta algocredito-backup.timer.
deployment/scripts/backup.sh

# Prueba de restauración: base temporal, se descarta al terminar.
deployment/scripts/restore.sh --test /var/backups/algocredito/database/<archivo>.dump

# Restauración real: exige la URL explícita y escribir RESTAURAR.
deployment/scripts/restore.sh --into "$DATABASE_URL" <archivo>.dump
```

**Un respaldo sin restauración probada no cuenta como respaldo.** El checklist
lo marca pendiente y el monitor levanta una alerta crítica.

---

## 13. Errores comunes

| Mensaje | Qué pasa | Qué hacer |
| --- | --- | --- |
| «El cliente todavía no está aprobado» | Falta aprobarlo | Clientes → aprobar |
| «El préstamo todavía no se ha desembolsado» | No admite cobros aún | Completar documentos y desembolsar |
| «La fecha operativa está cerrada» | Se intenta fechar en un día cerrado | Usar la fecha actual, o reabrir con permiso y motivo |
| «El usuario tiene una jornada de cajero abierta» | Bloquea retirarlo de Caja | Cerrar la jornada desde *Ver caja y cuadre* |
| «Debe completar el cuadre» | Hay un cuadre sin enviar o sin revisar | Enviar o revisar el cuadre de esa fecha |
| «El usuario todavía tiene efectivo bajo su custodia» | Hay fondos sin devolver | Devolver el fondo a la bóveda |
| «Este pago ya fue registrado» | Idempotencia: se pulsó dos veces | Ninguna acción; el pago está registrado una sola vez |
| «El próximo número no puede bajar» | Se intenta retroceder una secuencia | Solo se puede adelantar |
| «No tienes permiso para operar en esta sucursal» | Falta la sucursal en su acceso | Usuarios → asignar la sucursal |

---

## 14. Lo que el sistema nunca hace

- No edita ni elimina pagos confirmados, desembolsos confirmados ni recibos
  emitidos. Se corrigen con reversos.
- No usa punto flotante para cálculos financieros.
- No permite transiciones de estado inválidas.
- No corrige importes automáticamente al detectar una inconsistencia.
- No envía correo si SMTP está apagado.
- No muestra SQL, rutas internas ni trazas al usuario.
- No registra cédulas completas ni contraseñas en los registros.
