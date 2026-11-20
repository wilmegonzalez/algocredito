# Evolución del producto: listados y presentación — 2026-11-18

Solo frontend. Sin cambios en API, reglas financieras, RBAC/RLS, Billing, AlgoBack/3DS,
schema ni versión. Suscripción no se tocó.

## Cambios

- **Filtros recordados al volver de una ficha** (Clientes, Préstamos, Pagos, Cobranza,
  Empleados): búsqueda, filtros y página. `shared/services/list-state.service.ts` guarda el
  estado solo en la memoria de la pestaña mediante `SensitiveBrowserStateService`: ligado a
  usuario, empresa y sesión, borrado al cerrar sesión o cambiar de empresa, nunca en la URL ni
  en el almacenamiento del navegador (R-03). Un filtro pedido por la URL (`?estado=`,
  `?filtro=`, `?buscar=`, `?search=`) prevalece. `pickListState` solo acepta campos y tipos
  esperados; los valores de filtro se validan contra las opciones de cada pantalla.
- **Barra superior**: a partir de 1360 px la búsqueda cede ancho y «Sucursal · Fecha
  operativa» se lee completo (antes «SUC… Toda…»).
- **Clientes (tabla)**: filas a la mitad de alto. Se omite «Sin ocupación registrada» y
  «Creado por» solo aparece mientras el cliente no está aprobado (cuando importa para la
  revisión). Columna de acciones fija a la derecha.
- **Cobranza**: columna del cliente legible e importes sin partir; «Historial» compacto (el
  nombre accesible sigue siendo «Historial y compromisos»); acciones fijas a la derecha.
  Los indicadores «Cuotas que vencen hoy» y «Clientes con atraso» se ven como acciones,
  con `aria-pressed` del filtro activo, y en móvil son filas compactas.
- **Inicio**: «Cobros próximos» mide su contenido (antes 330 px fijos con espacio vacío).
- **Cuentas**: «Solicitudes y devoluciones» con la jerarquía tipográfica del resto de
  superficies y botón pequeño.

## Validación (local, sin producción)

- Unitarias 1894/1894 (5 nuevas del servicio); `npm run verify` PASS (683 TS).
- E2E nuevo `e2e/product-evolution/capture.e2e.ts` (config
  `playwright.product-evolution.config.ts`, arnés `onboarding-local-e2e.test.sh` con
  `LOCAL_UI_DEVELOPMENT=1 ACCOUNTS_UI_E2E=1`): capturas de 18 pantallas a 1440/390 px y persistencia real de
  búsqueda y filtro (Clientes → ficha → atrás; Préstamos). Chromium 2/2 y WebKit 2/2.
- Regresión UX fase 2 (tablas desplazables, cabecera): 6/6.

## Fuera de alcance

- Persistir filtros en Cuentas, Auditoría y Usuarios (Cuentas ya sincroniza pestañas en la URL).
- Encabezado fijo de la columna de acciones solapa el último título cuando la tabla se
  desplaza; aceptado para mantener las acciones visibles.
- Rediseño de la caja de filtros de Cuentas y del árbol del plan de cuentas (100 cuentas
  desplegadas): requiere decisión de producto sobre el estado inicial plegado.

## Consolidación — 2026-11-18

- **Cobranza (tabla)**: sin columnas fijas. La tabla compacta cabe sin desplazamiento a
  1440 px (encabezados en dos líneas, «Historial»/«Gestionar» apilados); con menos espacio
  (contenedor < 1060 px: 1280 px con menú, tableta, móvil) cada préstamo pasa a ficha en
  rejilla mediante container query. Nada tapa encabezados ni importes.
- **Cuentas (filtros)**: banda propia bajo el encabezado; búsqueda con icono que crece,
  estado y actividad del mismo ancho y Buscar a la misma altura (42 px; 44 px táctil en
  tableta/móvil, donde Buscar comparte fila con el último selector). Exportar CSV pasa al
  encabezado. Mismos ids, filtros y permisos.
- **Plan de cuentas**: con más de 30 cuentas abre con clases visibles y grupos plegados;
  cada grupo plegado indica cuántas cuentas contiene. «Expandir todo / Contraer todo»
  discretos; la búsqueda sigue mostrando coincidencias dentro de grupos plegados. La
  expansión se recuerda en la sesión (ids inexistentes se descartan). Toggles de 24 px con
  `aria-expanded` y foco visible. Sin cambios de códigos, jerarquía ni saldos.
- **Persistencia ampliada** (mismo `ListStateService`): Cuentas (búsqueda, estado,
  actividad, página; `?estado=`/`?actividad=` prevalecen; página inexistente vuelve a la 1),
  Usuarios (búsqueda y filtro) y Auditoría general (búsqueda, acción, entidad, resultado,
  fechas, familia, sección y página; no recuerda la sucursal, la sección se valida contra
  los permisos actuales y un enlace con `?search=` o la bitácora de un usuario no restaura).
- `e2e/accounts/accounts.e2e.ts`: la aserción de filtros apuntaba a dos selectores (fallo
  conocido de HEAD); ahora compara Buscar con `#accounts-activity` y el fondo del selector con
  el del campo de búsqueda.

Validación: unitarias 1896/1896 (árbol plegado, conteo, búsqueda, expandir/contraer);
`verify` PASS; E2E `product-evolution` Chromium 6/6 y WebKit 6/6 (Cobranza a 390/768/1280/1440
sin desplazamiento ni celdas fijas, filtros de Cuentas a 1440/768/390, árbol con teclado y
recortes a tres anchos, persistencia de Cuentas/Usuarios/Auditoría y prioridad de la URL);
UX fase 2 6/6; Cuentas integral Chromium 3/3 y WebKit 1/1. Ejecutado en un worktree temporal con HEAD +
estos cambios, porque otra sesión modifica en paralelo `role-memberships` y hoy no compila.

## Integración con membresías de Roles — 2026-11-18

Ambos trabajos conviven en el árbol principal. Cobranza conserva la vista elegida
a 390/768/1280/1440 px. Tabla usa una región desplazable con flechas de teclado,
una indicación en pantallas estrechas y Fichas como opción explícita. Las etiquetas
accesibles quedan contenidas en la región para evitar desbordamiento de página.
Los listados siguen aislados por empresa, usuario y sesión. Las rutas de membresía
y sus guardas vigentes se documentan en [Membresías de roles](ROLE_MEMBERSHIPS.md).

Frontend integrado: 1900/1900 y verify. E2E: evolución 7/7 en Chromium y WebKit, membresías 2/2 por motor
en Chromium/WebKit/Firefox, navegación/tablas 2/2 por motor y Cuentas integral
3/3 Chromium y 1/1 WebKit. PostgreSQL
desechable: 52 PASS, 0 FAIL, 1 SKIP de volumen SoD. La primera ejecución
carecía de la semilla ACCOUNTS_UI_E2E y de los nombres accesibles correctos
del selector en la prueba. La ejecución final incluye la semilla, comprueba
los nombres y valida la corrección del desborde que apareció en ambos motores.

## Seguimiento de Cartera y Cobranza — 2026-11-19

- Cobranza descarta la búsqueda pendiente al limpiar filtros. Un término usado
  antes de limpiar se puede buscar de nuevo. Si falla la consulta, se retiran
  las filas y acciones del resultado anterior y se reintenta el filtro aplicado.
- El historial de responsables de Gestión de cartera cancela las consultas
  superadas y presenta únicamente los resultados del último filtro o página.
- Tres regresiones reproducidas antes del cambio. `npm run verify` y 1939/1939
  unitarias de frontend aprobadas. Backend focal 8/8. PostgreSQL de Cobranza
  34/34; Cartera 8/8 entre pruebas de servicio y PostgreSQL con rol de aplicación
  restringido, incluida la colisión de asignaciones. En ambos motores,
  Chromium y WebKit, evolución 8/8 y Cartera 2/2 (recorrido de asignación y
  regresión del servidor). Bases sintéticas desechables.

Cambios de presentación y coordinación de consultas. Se reutilizan los
servicios, permisos y flujos de búsqueda, seguimiento y asignación existentes.

## Centro operativo — 2026-11-19

Pestañas más compactas con flechas, Inicio y Fin. Fecha, estado e indicadores
se leen por separado, con los importes originales por moneda. Observaciones
tiene su etiqueta encima y el cierre se presenta en su propio bloque, con
botón de ancho natural y confirmación existente.

Chromium y WebKit 3/3 cada uno en escritorio, tableta y móvil. La prueba
valida el bloqueo por pendientes y cancela la confirmación sin enviar un
cierre. Solo presentación y navegación local.
