# Empleados y nómina

## Por qué `Employee` no es `User`

`users` es **global**: no tiene `tenant_id` y la misma persona puede trabajar
para dos empresas a través de `memberships`. Un empleado pertenece a una
empresa concreta, tiene sueldo, contrato y expediente, y muy a menudo **no
accede al sistema**: el mensajero cobra nómina y no tiene usuario. Al revés
también pasa: el contador externo tiene usuario y no está en nómina.

Por eso el vínculo es opcional —`employees.user_id`— y único **por empresa**.
Todo lo que cobra cuelga de `employee_id`, nunca de `user_id`: retirarle el
acceso a alguien no puede mover su historia laboral.

## Código del empleado

Las altas nuevas reciben `EMP-00001`, consecutivo permanente por empresa. No
lo elige el navegador ni depende de la fecha de contratación. El backend
calcula el siguiente número dentro de la transacción del alta, con un advisory
lock por empresa y el `UNIQUE(tenant_id, employee_code)` existente como defensa
final. Se cuentan también inactivos y bajas; la aplicación no elimina
físicamente expedientes. Una transacción revertida no consume un número.

Los códigos existentes —incluidos los legacy con sufijo hexadecimal— y los
snapshots se conservan tal como fueron emitidos; el cambio aplica a las altas
nuevas. El consecutivo crece de cinco a nueve dígitos (máximo 999 999 999);
agotarlo devuelve `409 EMPLOYEE_CODE_EXHAUSTED`, nunca vuelve a cero. No requiere
migración ni cambia el schema.

## Código del período de nómina

Cada período nuevo recibe `NOM-AAAAMM-NN`, por ejemplo `NOM-202610-01`.
AAAAMM se toma de la fecha de inicio del período; NN cuenta los períodos de la
misma empresa y mes. El contador incluye períodos anulados para no reutilizar
una referencia comunicada, se reserva transaccionalmente y crece a `100` si
supera 99. Los códigos históricos, recibos, snapshots y referencias contables
no se modifican. Este código identifica el período: no participa en cálculos,
montos, aprobaciones ni asientos.

La cédula y el RNC se presentan con guiones; el payload de empleados conserva
su número sin separadores en altas o al cambiarlo. En edición, un documento
sin cambios conserva su representación almacenada; no se recanonicaliza la
historia por formatear la pantalla. Pasaporte y otros documentos conservan letras.
Los importes usan la directiva compartida `appAmountInput`: separadores en la
pantalla y valor numérico en el modelo/API.

`PATCH /api/employees/:id` edita el expediente sin exigir `baseSalary`,
`currency` ni `payFrequency` y rechaza esos campos. El salario conserva su
ruta específica, permiso, fecha de efecto y motivo. El schema de alta sigue
exigiendo salario válido; no se relaja la validación de contrato.

## Las cuatro decisiones que sostienen el módulo

### 1. Los snapshots

`payroll_items` guarda `employee_snapshot` y `base_salary_snapshot`. Si en
marzo sube el sueldo, la nómina de febrero —ya pagada— no cambia.

Es el requisito que más fácil se rompe: basta con leer el sueldo actual al
imprimir el volante en lugar de la copia guardada. Y el que peor se detecta,
porque solo se nota meses después, cuando alguien reimprime un recibo antiguo.
Hay una prueba contra PostgreSQL real que sube el sueldo de 40 000 a 60 000 y
comprueba que el renglón cerrado sigue diciendo 40 000.

### 2. La nómina cerrada es intocable desde la base

Un trigger rechaza `INSERT`, `UPDATE` y `DELETE` sobre los renglones de un
período `CLOSED`:

```text
ERROR: La nomina esta cerrada y no admite cambios. Anulala y crea otra.
```

Vive en la base y no solo en la API porque es el único sitio que no se puede
rodear. Misma decisión que con los pagos confirmados: se reversa, no se edita.

### 3. Sin punto flotante

Todo el cálculo trabaja en centavos con `bigint`. Un sueldo de 45 000,00 con
un 2,87 % en `double` da 1 291,4999999999998, y el redondeo puede irse un
centavo hacia el lado equivocado; repetido en ochenta empleados, la nómina no
cuadra con la transferencia y nadie sabe dónde está el descuadre.

Hay una prueba que fija exactamente ese caso.

### 4. Ninguna regla fiscal dominicana cableada

No hay TSS, ni AFP, ni ISR escritos en el código. `payroll_concepts` aporta
los **mecanismos** y cada empresa aporta los valores:

| Cálculo | Qué hace |
| --- | --- |
| `FIXED` | Importe fijo |
| `PERCENT_OF_BASE` | Porcentaje del salario base |
| `PERCENT_OF_GROSS` | Porcentaje del bruto, calculado con el bruto ya cerrado |
| `PER_HOUR` | Tarifa por hora, para extras |
| `MANUAL` | Se escribe al calcular el período |

Cada concepto admite un tope (`cap_amount`), porque muchas cotizaciones dejan
de aplicarse pasado cierto salario.

Un número cableado se convierte en un error silencioso el día que cambia la
ley, y en una migración de datos el día que la empresa opera fuera del país.

## Bonos puntuales y bases de deducciones

Un bono de una sola nómina se registra como un concepto `EARNING` con cálculo
`MANUAL`, y se asigna a un empleado y período al preparar el cálculo. No se
agrega al salario pactado ni se repite automáticamente en períodos futuros.
El backend toma el nombre y código del concepto configurado por la empresa.

Cada deducción con una base porcentual o progresiva puede elegir qué códigos de
ingresos forman esa base. La selección es independiente por concepto de
deducción; por eso un bono puede entrar en una base y quedar fuera de otra.
`BASE_SALARY` representa el salario ordinario. Una selección vacía significa
base cero. Si no se activa una selección personalizada, se conserva exactamente
la base que usaba ese concepto antes del cambio. No hay una clasificación legal
de bonos codificada: la empresa configura el criterio con su asesoría laboral
y fiscal.

Al calcular, cada deducción basada en reglas guarda un snapshot de la fórmula,
ingresos y montos incluidos, deducciones restadas y efecto del tope. Editar un
concepto no cambia una nómina ya calculada; una nueva recalculación de un
período abierto usa la configuración vigente y genera un nuevo detalle. Una
nómina aprobada o cerrada no se recalcula automáticamente.

La configuración de bases y el snapshot se incorporan en schema 153. La
migración 153 es nueva; las migraciones históricas no se modifican.

## Orden del cálculo

No es casual. El salario base del empleado corresponde a su frecuencia de
pago. Antes de calcular, se convierte a la frecuencia del período (12 mensual,
24 quincenal, 26 catorcenal o 52 semanal, en centavos). Así, un sueldo mensual
de RD$100 000 genera RD$50 000 de salario ordinario en una quincena completa.
Los días trabajados, si se declaran, prorratean ese importe del período. La
copia de `base_salary_snapshot` conserva el salario pactado y la frecuencia
del empleado queda en `employee_snapshot`; el volante distingue ese salario
del bruto efectivamente devengado.

Los topes mensuales y tramos progresivos se ajustan a la frecuencia del
período. Los conceptos fijos y los importes manuales siguen siendo importes
por ejecución de nómina: no se dividen automáticamente.

El orden restante:

1. Salario ordinario, prorrateado si se declaran días trabajados.
2. Horas extras, si existe un concepto por hora.
3. Ingresos adicionales: bonos y comisiones, fijos o sobre la base.
4. **Bruto** = suma de lo anterior.
5. Deducciones, que ya pueden mirar el bruto.
6. Adelantos, que nunca descuentan más que su saldo.

Los porcentajes sobre el bruto se calculan **después** de cerrarlo. Si se
calcularan sobre la marcha, el resultado dependería del orden en que la
empresa creó sus conceptos: el mismo sueldo daría dos netos distintos en dos
empresas con las mismas reglas.

Dos topes más: **el neto nunca es negativo** —un neto negativo en una
transferencia no significa nada; el exceso queda como deuda y se resuelve
fuera de la nómina— y **un adelanto nunca descuenta más que su saldo**.

## Estados

```text
DRAFT ──calcular──► CALCULATED ──revisar──► IN_REVIEW
                         │                      │
                         └──────aprobar─────────┴──► APPROVED ──cerrar──► CLOSED
```

Se puede aprobar directo desde `CALCULATED`: en una empresa de tres personas,
exigir un paso de revisión formal sería teatro. Recalcular en revisión es
legítimo —es lo que se hace al corregir algo—; después de aprobar, no.

Desde cualquier estado vivo se anula. Desde `CLOSED`, no.

**Los adelantos se liquidan al cerrar**, no al calcular. Mientras la nómina se
recalcula veinte veces, el saldo del empleado no puede bajar veinte veces.

## Permisos

Tres familias separadas. Quien lleva el expediente de personal no ve sueldos,
y quien prepara la nómina no la aprueba.

| Familia | Permisos |
| --- | --- |
| Expediente | `employees.view`, `.create`, `.edit`, `.terminate`, `.documents.*` |
| Salario | `employees.salary.view`, `.salary.manage`, `.advances.manage` |
| Nómina | `payroll.view`, `.manage`, `.approve`, `.cancel`, `.concepts.manage` |

`employees.salary.view` **omite, no enmascara**: sin él los campos salariales
no salen del servidor. Enmascarar en pantalla dejaría el importe viajando en
la respuesta, a un clic de las herramientas del navegador. La respuesta lleva
`salaryHidden: true` para que la pantalla no confunda «no puedes verlo» con
«gana cero».

`payFrequency` también se reserva: junto con el cargo revela el orden de
magnitud del sueldo.

`payroll.approve` y `payroll.cancel` **no dependen** de `payroll.manage`, a
propósito: separar quién prepara de quién aprueba solo funciona si los
permisos no se arrastran entre sí.

## Dos reglas de negocio que conviene revisar

- **El salario no se mueve editando la ficha.** Tiene ruta y permiso propios y
  exige motivo y fecha de efecto. Si se pudiera cambiar desde la ficha, un
  cambio de teléfono y una subida de sueldo quedarían registrados igual.
- **No se da de baja a alguien incluido en una nómina sin cerrar.** Dejaría
  ese período calculando sobre un empleado que ya no existe para el resto del
  sistema.

## API

Reutilizable por el móvil sin cambios: el backend es la fuente de verdad y
ninguna regla vive en el cliente.

```text
GET    /api/employees                        listado paginado y filtrado
POST   /api/employees
GET    /api/employees/:id
PATCH  /api/employees/:id
GET    /api/employees/:id/history
PUT    /api/employees/:id/salary             permiso propio
POST   /api/employees/:id/termination
POST   /api/employees/:id/reactivation

GET    /api/payroll/periods
POST   /api/payroll/periods
GET    /api/payroll/periods/:id
POST   /api/payroll/periods/:id/calculation
POST   /api/payroll/periods/:id/review
POST   /api/payroll/periods/:id/approval
POST   /api/payroll/periods/:id/closure
POST   /api/payroll/periods/:id/cancellation
GET    /api/payroll/periods/:id/payslips/:itemId
```

## Pendientes registrados en la documentación histórica

- Conceptos y adelantos: el esquema y el cálculo están; faltan sus rutas de
  administración.
- Documentos del empleado: tabla lista, falta la subida.
- Volante en PDF y nómina en Excel.
- Los ocho reportes, que entran en el catálogo de reportes existente.
- Todo el frontend.
