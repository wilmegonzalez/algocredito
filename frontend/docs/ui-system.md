# Sistema visual de AlgoCrédito

Toda pantalla se compone con las mismas piezas. Las define `src/styles.scss`
(sección «Sistema de componentes compartido») y un puñado de componentes en
`src/app/shared/ui`. Una pantalla no redefine su aspecto: si le falta algo,
se añade aquí.

## Anatomía de una pantalla

```
← Volver a …                                   (solo fichas y detalles)
ANTETÍTULO
Título                                [secundarias] [primaria]
Descripción breve

[búsqueda]  [filtros]  [vista]                 (.page-toolbar)

contenido (.surface / tabla / tarjetas)
```

* `app-page-header` — `eyebrow`, `title`, `description`, `backLink`/`backLabel`;
  las acciones se proyectan dentro. Una descripción con partes condicionales va
  en `<p slot="description">`.
* `.page-toolbar` — fila de búsqueda (`.search-box`) y filtros
  (`.filter-tabs` / `.segmented-control`). En móvil la búsqueda ocupa su fila.

## Botones

| Clase | Uso | Ejemplos |
|---|---|---|
| `.button.primary` | la acción principal del contexto, una sola | Guardar, Confirmar, Registrar pago, Aprobar, Crear |
| `.button.secondary` | acciones frecuentes de menor peso | Cancelar, Volver, Ver detalle, Descargar |
| `.button.ghost` | terciarias en línea (tablas, pies, notas) | Editar política, Reabrir |
| `.button.danger` | destructivas o irreversibles; siempre tras confirmación | Eliminar, Anular, Revertir, Archivar |
| `.button.danger.ghost` | peligro ligero dentro de filas | Rechazar, Archivar (fila) |

`.small` reduce la altura para filas y tarjetas. Un `.button` sin variante no
existe: se ve como texto suelto.

Las acciones que navegan conservan `<a routerLink>` con la variante visual de botón
cuando son importantes para completar la tarea. Los enlaces textuales quedan para
referencias dentro del contenido. No asignar `role="button"` a la navegación ni
quitarle su semántica nativa de enlace. Usar `<button type="button">` para acciones
y `type="submit"` para enviar formularios.

Las etiquetas largas se ajustan al ancho disponible. No fijar nowrap o anchos que
recorten el texto. Mantener disabled real/aria-disabled, aria-busy y feedback existente;
una variante ligera no debe trivializar revocaciones, suspensión o desactivación.

Más de dos acciones secundarias en una fila van en `app-row-actions-menu`
(una visible + menú «Más acciones»), nunca cuatro botones por fila.

## Estados

`app-status-badge [value]="codigo"` es la única forma de pintar un estado.
La etiqueta sale de `statusLabel`; `label` solo cuando el módulo tiene una
traducción más precisa («Vigente» para una política). Para indicadores que no
son un estado guardado: `label` + `tone`.

Familias (definidas en `styles.scss`, `.status:is(...)`):

| Familia | Sentido | Códigos |
|---|---|---|
| positive | vigente, aprobado, hecho | ACTIVE, APPROVED, PAID, CONFIRMED, DISBURSED, RECEIVED, RECONCILED, RESOLVED, POSTED, OPEN… |
| warning | pendiente de alguien | PENDING, PENDING_APPROVAL, UNDER_REVIEW, SUBMITTED, READY_FOR_DISBURSEMENT, PARTIAL, REQUESTED… |
| negative | mora, rechazo, fallo | OVERDUE, PAST_DUE, DEFAULTED, REJECTED, VOIDED, REVERSED, EXPIRED, SUSPENDED, ESCALATED… |
| info | en curso sin alarma | DRAFT, DISPATCHED (en tránsito), JUSTIFIED, RESTRUCTURED… |
| neutral | terminal sin conflicto | INACTIVE, CANCELED, CLOSED, ARCHIVED, SETTLED… |

El color nunca va solo: el punto y el texto acompañan.

## Tablas

`.table-wrap > table.data-table`. Filas de 44–48 px; cabeceras en mayúsculas
pequeñas. Clases de celda:

* `.numeric` / `.amount` / `.money` — a la derecha, cifras tabulares.
* `.row-actions` — a la derecha, sin partir, lo estrecha que pueda.
* `.compact` en la tabla — sin ancho mínimo, para diálogos.

Paginación: `app-pagination-bar`. Vacío: `app-empty-state`. Carga:
`.skeleton` (o `.skeleton-rows` para una lista).

## Vistas de colección y fichas

`app-collection-view` ofrece `TABLE`, `CARDS` y `LIST` con etiquetas Tabla,
Tarjetas y Lista. La página conserva datos, filtros, permisos y paginación;
el selector únicamente cambia la presentación. `readCollectionView` y
`saveCollectionView` recuerdan la preferencia por módulo en el navegador;
un valor desconocido o almacenamiento no disponible vuelve a tabla.

Tarjetas usan `.collection-grid > .collection-card`; listas,
`.collection-list > .collection-row`, dentro de `.surface-body`.
Comparten `.collection-card-header`, `.collection-meta` y
`.collection-actions`. Los enlaces de nombre usan `.collection-title`.
Las fichas usan `.surface-header` y `.surface-body.record-fields` para
separar etiquetas, valores e importes y acomodarse al ancho disponible.
Empleados es el primer consumidor del selector compartido; no se migran
otros módulos automáticamente.

Resumen de errores y aviso de borrador ocultan su host cuando están vacíos:
no deben consumir filas invisibles dentro de `.form-grid`.

## Formularios

`.form-grid` (dos columnas, una en móvil; `.full` ocupa las dos). Etiqueta
encima, `*` en lo obligatorio, ayuda en `<small>` o `.field-help`, error en
`.field-error` escrito en castellano. Casillas: `label.checkbox`.

Diálogos: `.modal-backdrop.form-modal > .modal` con `.modal-header`, cuerpo
`.form-grid.panel-body` (o `.modal-body`), y `.modal-actions` (o
`.modal-footer`) con Cancelar a la izquierda y la primaria al final.

## Avisos

`.notice` con `.info`, `.warning` o `.error`: franja con borde a la izquierda.
`.load-error` para fallos de carga con «Reintentar». `.form-error` dentro de
un formulario.

## Tipografía y fechas

Piso de 11 px en toda la aplicación. Fechas siempre con `appDate`
(`short`, `medium`, `long`, `dateTime`, `mediumDateTime`, `month`, `time`);
nunca el `date` de Angular con un patrón escrito a mano. Importes con
`money`/`moneyAmount`; entradas de importe con `appAmountInput`.

## Puntos de quiebre

Cinco y solo cinco: 1024 (tableta), 900 (desaparece la barra lateral),
760, 700 (móvil) y 520 (móvil estrecho).

## Avisos y diagnóstico

`.notice.info`, `.notice.warning`, `.notice.error` y `.notice.success` expresan el tipo
de mensaje con texto, además del color. Cuando hay una acción, envolver la explicación
en `.notice-copy` y mantener el botón como hermano para permitir ajuste responsive.
No usar una fila flex de fragmentos de texto, títulos y enlaces independientes.
`role="alert"` comunica errores; `role="status"` anuncia resultados y actualizaciones.
No ocultar requisitos reales ni ofrecer acciones fuera de los permisos vigentes.

`app-api-error` conserva códigos, referencia y permisos diagnósticos en «Detalles
para soporte», plegado por defecto. La explicación y acción siguen visibles.
Un éxito anterior no debe presentarse junto a un error nuevo o una acción en curso.
La aplicación sigue mostrando la restricción real de ahorro representado.

Validación y comparaciones locales: [VISUAL_FOUNDATION](VISUAL_FOUNDATION.md#consistencia-cotidiana--2026-10-28).

## Identidad jurídica de solo lectura

Usar `app-financial-operator-summary` para razón social, documento, vínculo y
vigencia de la operadora. El titular de la suscripción se presenta aparte. No
convertir un campo protegido en editor por un cambio visual ni presentar una
revisión pendiente como una corrección de RNC que el usuario pueda hacer.
