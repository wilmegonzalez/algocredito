# Módulo de reportes

## Qué cambió, y qué no

El catálogo de reportes **ya existía en la API** desde antes de este trabajo:
`report-catalog.ts` publica veinticinco reportes con su categoría, su
descripción, sus columnas, qué filtros admite cada uno y qué permiso exige.
La aplicación móvil lo consumía desde el principio.

El cliente web no. Seguía llamando solo al endpoint antiguo `GET /api/reports`
—un resumen operativo— y lo pintaba entero en una sola pantalla: cartera,
cobros, flujo de caja, mora, reversiones y próximos vencimientos apilados uno
debajo de otro. Para llegar a la cartera por cobrador había que desplazarse
por encima de todo lo demás, y **cada reporte nuevo empeoraba la pantalla para
quien no lo usaba**.

Este trabajo es, casi entero, del lado web: adoptar en el navegador la
arquitectura que el servidor ya ofrecía.

## Cómo está organizado ahora

| Dirección | Qué es |
| --- | --- |
| `/reportes` | Catálogo: pestañas, buscador, categorías y tarjetas |
| `/reportes/:codigo` | Un reporte, en su propia pantalla |
| `/reportes/resumen` | El resumen operativo de siempre, conservado |

El catálogo se pinta con **metadatos, no con datos**. Abrirlo no ejecuta
ningún reporte: `GET /reports/catalog` devuelve las definiciones y el servidor
ya las recorta al permiso de quien mira y a los módulos activos. Por eso la
pantalla abre instantánea aunque haya veinticinco reportes.

### La ruta con parámetro va después de la literal

`/reportes/resumen` se declara antes que `/reportes/:code`. Al revés,
`resumen` se leería como el código de un reporte y esa pantalla sería
inalcanzable. Es el mismo error que ya se corrigió una vez en la API con
`/clients/document-availability`.

## Categorías

Las publica el servidor y el web respeta su orden. No hay una lista escrita
en el navegador: si la API añade una categoría, aparece sola.

| Código | Nombre | Reportes |
| --- | --- | ---: |
| `LOANS` | Préstamos | 10 |
| `COLLECTIONS` | Cobranza | 4 |
| `PAYMENTS` | Pagos | 1 |
| `CLIENTS` | Clientes | 3 |
| `OPERATIONS` | Operaciones y general | 5 |
| `CASH` | Cajas | 2 |

## Matriz de reportes

Los veinticinco exportan a PDF y a XLSX —hoja de cálculo real, no un CSV
renombrado— salvo que la persona no tenga `reports.export`. «Disponible»
depende del permiso indicado y, en Cajas, de que el módulo esté activo.

| Reporte | Categoría | Disponible | Vista nueva | PDF | Tabular | Estado |
| --- | --- | --- | --- | --- | --- | --- |
| Reporte de préstamos | Préstamos | Siempre | Sí | Sí | Sí | Listo |
| Cuotas | Préstamos | Siempre | Sí | Sí | Sí | Listo |
| Cartera | Préstamos | Siempre | Sí | Sí | Sí | Listo |
| Balance por antigüedad | Préstamos | Siempre | Sí | Sí | Sí | Listo |
| Préstamos vencidos | Préstamos | Siempre | Sí | Sí | Sí | Listo |
| Próximos a finalizar | Préstamos | Siempre | Sí | Sí | Sí | Listo |
| Préstamos terminados | Préstamos | Siempre | Sí | Sí | Sí | Listo |
| Adelantos y abonos a capital | Préstamos | `payments.view` | Sí | Sí | Sí | Listo |
| Reestructuraciones y refinanciamientos | Préstamos | `workouts.view` | Sí | Sí | Sí | Listo |
| Proyección de cobros | Préstamos | Siempre | Sí | Sí | Sí | Listo |
| Cobros por período | Cobranza | Siempre | Sí | Sí | Sí | Listo |
| Cobranza mensual | Cobranza | Siempre | Sí | Sí | Sí | Listo |
| Cartera por cobrador | Cobranza | Siempre | Sí | Sí | Sí | Listo |
| Promesas de pago | Cobranza | Siempre | Sí | Sí | Sí | Listo |
| Reporte de pagos | Pagos | `payments.view` | Sí | Sí | Sí | Listo |
| Clientes | Clientes | Siempre | Sí | Sí | Sí | Listo |
| Clientes activos | Clientes | Siempre | Sí | Sí | Sí | Listo |
| Clientes en mora | Clientes | Siempre | Sí | Sí | Sí | Listo |
| Flujo general del día | Operaciones | Siempre | Sí | Sí | Sí | Listo |
| Desembolsos | Operaciones | Siempre | Sí | Sí | Sí | Listo |
| Resumen de operaciones | Operaciones | Siempre | Sí | Sí | Sí | Listo |
| Balance general | Operaciones | `accounting.view` | Sí | Sí | Sí | Listo |
| Movimientos | Operaciones | Siempre | Sí | Sí | Sí | Listo |
| Cajas registradoras | Cajas | `cash.reports.view` + módulo Caja | Sí | Sí | Sí | Listo |
| Movimientos y totales por caja | Cajas | `cash.reports.view` + módulo Caja | Sí | Sí | Sí | Listo |
| Resumen operativo del período | — | Siempre | Conservada | Sí | Sí (CSV) | Legado |

## Favoritos, recientes y búsqueda

Reutilizan el mecanismo que ya usan clientes y préstamos
(`recent-items.service.ts`): viven en el navegador con una clave que incluye
empresa y usuario, así que **nunca se cruzan entre empresas** ni entre
personas en un ordenador compartido. Se añadió `REPORT` a los tipos
visitables, aparte de `SCREEN`, porque un reporte no es una pantalla
cualquiera: se abre con filtros y se repite mucho más.

Efecto secundario buscado: los reportes favoritos aparecen también en el panel
de acceso rápido, junto a los clientes y préstamos marcados.

La búsqueda **no llama al servidor**. El catálogo entero está en memoria —son
metadatos de veinticinco reportes— y filtrar en el navegador responde mientras
se teclea. Busca en título, descripción y nombre de categoría, ignorando
tildes y mayúsculas: quien escribe «antiguedad» con prisa encuentra «Balance
por antigüedad». El código interno (`AGING_BALANCE`) no se busca a propósito:
no es vocabulario de quien usa la aplicación.

## Cada reporte, en su pantalla

- **Filtros plegados** y solo los que ese reporte declara admitir. Pintar los
  seis siempre obliga a adivinar cuáles hacen algo, y el servidor ignora en
  silencio los que no: la persona cree haber filtrado y no filtró. El botón
  lleva un contador de cuántos hay puestos, para que cerrado no se confunda
  con sin filtrar.
- **Resumen antes que la tabla**: quien solo quería la cifra no baja a leer
  trescientas filas.
- **Importes y cantidades a la derecha**, con cifras tabulares, para que las
  columnas se comparen en vertical.
- **Paginación de servidor** con el total detrás: «página 3 de 40 · 987 filas».
- **La exportación ignora la página** a propósito. Un archivo llamado
  «reporte» con las veinticinco filas que había en pantalla es un archivo
  incompleto que nadie sabe que lo está.
- Estados de carga, vacío y error con reintento, distinguiendo «no hay datos
  en este período» de «falló la consulta».

## Lo que se pidió y no existe

La petición incluía un bloque de inventario, ventas y compras —productos,
caducidad, proveedores, cotizaciones, comisiones— y varios reportes generales
como cuentas de ahorro, callcenter, cumpleaños, mapa de clientes y copias de
seguridad.

**AlgoCredito no tiene esos módulos.** Es un sistema de préstamos, no un ERP:
no hay tabla de productos de venta, ni de proveedores, ni de cuentas de
ahorro. Crear pantallas de reporte vacías para ellos sería peor que no
tenerlas: prometen un dato que el sistema no puede dar.

Los que sí tenían equivalente real están en la matriz de arriba con su nombre
de AlgoCredito. Los que no:

| Pedido | Por qué no está |
| --- | --- |
| Ventas, ventas a crédito, antigüedad de ventas | No existe módulo de ventas |
| Productos, caducidad de productos | No existe inventario |
| Compras, antigüedad de compras, proveedores, cotizaciones | No existe módulo de compras |
| Comisiones de empleados | No hay esquema de comisiones |
| Cuentas de ahorro | No existe módulo de ahorro |
| Callcenter | No existe módulo de callcenter |
| Cumpleaños | El dato de nacimiento existe en clientes; el reporte no |
| Mapa de clientes | La geolocalización existe y tiene su propia pantalla, no un reporte |
| Copias de seguridad | Es operación del servidor, no un reporte de empresa; lo cubre `backup.sh` y el estado técnico de la instalación |
| Antigüedad de cuentas por pagar | Solo existe por cobrar: AlgoCredito presta, no compra a crédito |
| Análisis de gastos por categoría | Contabilidad registra asientos, no clasifica gastos por categoría |
| Reportes fiscales | No implementado; requiere decidir formatos DGII |

Los cuatro últimos son huecos reales, no confusiones de producto: se podrían
construir sobre lo que ya existe. Los demás requerirían módulos completos.

## Preparado para móvil

No hizo falta preparar nada: el móvil ya consume `GET /reports/catalog` y
`GET /reports/:codigo`. Ambos clientes leen del mismo catálogo, así que un
reporte nuevo aparece en los dos sin tocar ninguno de los dos.

## Cómo se comprueba

`e2e/reports.e2e.ts` corre contra la API y la base reales, no contra datos
simulados. Comprueba que el catálogo llega del servidor agrupado por área, que
la búsqueda encuentra «antigüedad» escribiendo «antiguedad», que un favorito
sobrevive a recargar, que cada reporte abre en su propia dirección y queda en
recientes, que una dirección inventada no llega a consultar al servidor, y que
un reporte sin rango de fechas no ofrece el filtro de fechas.

La suite navega **con clics, no con recargas**. Cada carga completa de la
aplicación pide un refresco de sesión, y encadenar varias en un minuto agota
el limitador: `POST /api/auth/refresh` empieza a responder 429 y la sesión
muere a mitad de la suite. Nadie usa la aplicación recargando ocho veces
seguidas; la prueba tampoco.

La lógica del catálogo —búsqueda, agrupación, favoritos, recientes, qué
filtros corresponden a cada reporte— vive en `reports-catalog.logic.ts` como
funciones puras, con quince comprobaciones propias que no necesitan navegador.

## Personal y nómina

Ocho reportes nuevos, en su propia categoría del mismo catálogo. No son un
módulo aparte: la pantalla de reportes ya sabe agrupar por categoría, así que
aparecen solos en `Todos`, en el buscador y en favoritos.

| Reporte | Permiso | Qué responde |
| --- | --- | --- |
| Empleados | `employees.view` | Quién trabaja aquí, en qué cargo y sucursal |
| Contratos por vencer | `employees.view` | A quién se le acaba el contrato en 90 días |
| Salarios vigentes | **`employees.salary.view`** | Cuánto gana cada activo |
| Adelantos al personal | `employees.advances.manage` | Qué se adelantó y qué falta descontar |
| Nómina por período | `payroll.view` | Renglón por renglón de cada nómina |
| Masa salarial | `payroll.view` | Coste por sucursal y departamento |
| Ingresos y deducciones | `payroll.view` | Cuánto pesó cada concepto |
| Historial por empleado | `payroll.view` | Todo lo cobrado por una persona |

Tres decisiones que conviene conocer:

**Los importes exigen permiso salarial.** «Salarios vigentes» pide
`employees.salary.view`, no `employees.view`. Quien lleva el expediente
laboral lista la plantilla y los contratos por vencer; no ve cuánto gana
nadie. Una prueba lo fija, para que un reporte nuevo no filtre sueldos por la
puerta de atrás.

**Salen de la copia, no de la ficha.** Los reportes de nómina leen
`employee_snapshot`, guardado al calcular. Un reporte de febrero dice el cargo
y el sueldo que la persona tenía en febrero, aunque hoy sean otros.

**Las nóminas anuladas quedan fuera.** No se pagaron: incluirlas inflaría la
masa salarial con dinero que nunca salió.
