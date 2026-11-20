# Visor de reportes — modernización (2026-11-19)

Alcance: el visor genérico `/reportes/:code` (`report-detail.page`), que sirve los 33 reportes del
catálogo (cartera, cuotas, mora, cobros, pagos, desembolsos, clientes, caja, operaciones y nómina).
Solo frontend: sin API, SQL, schema, versión, cálculos, permisos ni formatos de exportación nuevos.
Cuentas de ahorro (reporte de movimientos) y estados financieros tienen pantallas propias, ya
certificadas en sus entregas; no se tocaron.

## Defectos corregidos

- **Tipos de columna sin reconocer.** El servidor envía `integer` (12 columnas y 3 resúmenes) y
  `date` (14 columnas); la pantalla solo conocía `number`/`money`/`percent`. Las cantidades salían a
  la izquierda y sin separador de miles, y las fechas en ISO. Ahora `integer` va a la derecha con
  miles y `date` se escribe `dd/MM/yyyy` sin moverse de día.
- **Respuesta tardía.** Una consulta lenta podía llegar después de la nueva y pintar filas de otro
  filtro. Cada consulta cancela la anterior.
- **Exportación incoherente.** El archivo usaba los filtros del panel aunque no se hubieran
  aplicado. Ahora el panel edita un borrador; tabla, resumen y archivo salen de los aplicados.
- **Cambio de reporte en la misma pantalla.** Al ir de un reporte a otro (favoritos, recientes) se
  reutilizaba el componente y seguía el reporte anterior. Ahora se escucha el parámetro de la ruta.
- **Selector de estado vacío.** El servidor no enviaba los valores y el selector salía sin
  opciones. Resuelto con el filtro de estado del servidor (sección siguiente).

## Mejoras

- Filtros aplicados visibles como fichas, cada una con su botón para quitarla.
- Validación del rango de fechas antes de consultar (`aria-invalid` y mensaje asociado).
- Tamaño de página 10/25/50/100 (lo que admite el servidor) y tramo «1–25 de N».
- Enlaces a la ficha del préstamo o del cliente cuando la fila trae su UUID y la persona tiene
  `loans.view` o `clients.view`; la ficha vuelve a comprobar el acceso.
- Filtros recordados por reporte con `ListStateService`: solo en memoria, por usuario/empresa/
  sesión, validados campo a campo (fechas ISO, UUID, estado, tamaño de página). Una sucursal u
  opción que el servidor ya no ofrece se descarta y se vuelve a consultar.
- Mientras llega una consulta se deja ver la anterior atenuada; estado vacío distinto con y sin
  filtros; `caption`, `scope="col"`, `aria-busy` y anuncio del total para lectores de pantalla;
  controles de 44 px en móvil.

## Filtro de estado servido por la API (autorizado por el propietario)

La consulta de cada reporte ya filtraba por estado (`$5` en `reports.repository.ts`), cada una en
su dominio, pero el servidor nunca enviaba los valores. Ahora `report-catalog.ts` declara
`statusFilter` (rótulo y valores) por reporte, con los valores de cada columna según el esquema:

| Reportes | Rótulo | Valores |
|---|---|---|
| Préstamos | Estado | los 10 de `loan_status` |
| Cartera, Vencidos, Próximos a finalizar | Estado | DISBURSED, ACTIVE, DEFAULTED |
| Cuotas, Proyección de cobros | Estado de la cuota | PENDING, PARTIAL, PAID |
| Reestructuraciones | Estado | los 6 de `loan_workouts` |
| Cobros por período, Pagos | Estado del préstamo | préstamos con dinero fuera |
| Promesas | Estado | OPEN, KEPT, BROKEN, CANCELED |
| Clientes, Clientes en mora | Estado | ACTIVE, INACTIVE |
| Desembolsos | Estado | CONFIRMED, REVERSED |
| Cajas | Estado de la caja | ACTIVE, INACTIVE, ARCHIVED |
| Movimientos de caja | Estado | CONFIRMED, POSTED, VOIDED, REVERSED |

`supportsStatus` se deriva de esa tabla. Único cambio de catálogo: «Clientes activos» deja de
ofrecer un estado (su consulta ya fija ACTIVE). Las respuestas incluyen `options.statuses`; un
estado fuera de la lista responde 400 `REPORT_STATUS_INVALID` en pantalla y exportación, y uno
enviado a un reporte sin filtro se ignora, como los demás filtros no declarados. El archivo
exportado describe el filtro en palabras («Estado: Activo»). Sin SQL, cálculos, permisos ni schema.

## Reutilizado

Paginación, estado vacío, insignias de estado, formateadores de dinero/cantidad, `ListStateService`,
la exportación del servidor (archivo completo, enmascarado sin `sensitive.export`, neutralización de
fórmulas) y el alcance por sucursal/cartera/empresa del backend, que ya tienen sus pruebas
(`postgres-data-export-integrity`, `postgres-authorization-policy`, `reporting-integrity`).

## Pruebas

- Unitarias frontend: `report-detail.logic.spec.ts` (8) y `report-detail.page.spec.ts` (9);
  `npm run verify` PASS. Backend: `report-status-filter.test.ts` (catálogo ↔ consultas, nombres)
  y una subprueba PostgreSQL en `postgres-authorization-policy.test.ts` (valores, aplicación,
  400 en pantalla y archivo, descripción en el XLSX, reporte sin filtro). PostgreSQL completo
  1675 PASS / 0 FAIL / 10 SKIP condicionales; backend 1188 PASS y build PASS.
- E2E con datos sintéticos y PostgreSQL desechable, Chromium 2/2 y WebKit 2/2:

```bash
LOCAL_UI_DEVELOPMENT=1 ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 CASH158_UI_E2E=1 \
  VISUAL_BROWSER=chromium LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.reports-modernization.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh
```

  Cubre alineación y formato, total anunciado, XLSX descargado con las filas de la pantalla,
  búsqueda vacía, rango inválido, filtro de estado (filas y ficha), fichas, tamaño de página, enlace y regreso con filtros
  conservados, nada en la URL, y Cuotas/Pagos a 1440, 768 y 390 px sin desbordes.

## Integración con Dashboard

Ambos trabajos conviven en el árbol actual. La única corrección fue en el visor:
si falla una consulta, las filas anteriores se identifican como tales y se
bloquea PDF/XLSX hasta que el servidor devuelva el resultado de los filtros
aplicados. La regresión reprodujo un envío indebido tras un 503 y pasó con la
corrección, incluido el reintento exitoso.

- Frontend: `npm run verify` PASS y 1920/1920 unitarias.
- Backend: typecheck PASS y 1188 PASS, 0 FAIL, 251 SKIP condicionales en
  `npm run test:build`. La primera ejecución falló en una aserción de tiempo
  de `worker-loop` ajena a ambos módulos, superada al repetir la suite.
- PostgreSQL desechable: Dashboard 82 PASS y Reportes 53 PASS, sin fallos ni
  omisiones. La suite de reportes verificó paginación, filtros y exportaciones
  XLSX/PDF con casos de permisos, cartera, sucursal y empresa. Se comprobó
  también la ejecución paginada de los 33 reportes con el rol de aplicación
  restringido (1 PASS). La ejecución inicial de los siete archivos con ese rol
  chocó con el DDL y la limpieza de fixtures. Esos siete archivos pasaron con
  el rol de fixtures del arnés canónico, sin cambios de privilegios de la aplicación.
- E2E: Dashboard 2/2 y Reportes 2/2 en cada motor, Chromium y WebKit. Los casos
  de navegador de Reportes cubren Préstamos, Cuotas y Pagos.

**GO técnico integrado local.**

## Escalabilidad de consultas

- Préstamos, Cartera, Vencidos, Próximos a finalizar, Terminados, Cuotas y
  Proyección de cobros ordenan por columnas declaradas en el catálogo. Se usan
  expresiones SQL permitidas y un ID como desempate. Las columnas monetarias
  multimoneda y los otros 26 reportes conservan su orden canónico.
- El visor evita descargar el directorio. En esas siete consultas, el filtro
  ofrece búsqueda por nombre de cliente con páginas de 25. Conserva el cliente
  aplicado en la consulta y exportación. El contrato anterior mantiene sus
  opciones para los consumidores que no activan el nuevo modo.
- XLSX/PDF usan la misma selección y orden del servidor. La recuperación de
  datos completa evita repetir la consulta por cada lote de 500. Se conservan
  las reglas de enmascarado, auditoría y los resúmenes canónicos.

En una base sintética con 5.000 clientes, la respuesta de opciones pasó de
485 KB a 75 KB sin cliente seleccionado. La búsqueda trae 25 coincidencias.
Las pruebas comprueban aislamiento por empresa, sucursal y cartera.

Validación local: `npm run verify` y 1940/1940 unitarias de frontend.
PostgreSQL de Reportes y exportaciones 53/53. Batería compartida de volumen,
roles y los 33 reportes con el rol de aplicación 25/25. Chromium y WebKit
3/3 por motor, con validación del cliente aplicado, orden persistido y
parámetros de exportación. Solo bases sintéticas desechables.
