# Corrección de GHSA-mrhx-c7xc-m3w5 — compatibilidad de validadores

Autorización expresa del propietario,30/10/2026: actualizar Zod y adaptar únicamente
validadores/compatibilidad para conservar los contratos existentes, incluso en Financial Core.
No se autorizaron cambios económicos, SQL, migraciones, datos persistentes, Billing/AlgoBack,
versión comercial, commit ni despliegue. Estado y resultados vigentes: `docs/PROJECT_STATE.md`;
informe de cierre: `deployment/reports/zod-release-closure-2026-10-30.md`.

## Dependencia y alcance

Backend: **Zod3.25.76 → Zod4.6.7**, paquete oficial `zod`, versión exacta y lock actualizado.
Sin forks, monkeypatches, alias a3.x ni nueva dependencia runtime. No se usa `zod/v3`.
La distribución oficial incluye entradas históricas que la aplicación no importa; las pruebas
comprueban el módulo efectivamente cargado y el rechazo acotado de colecciones grandes.

Referencias: [aviso de seguridad](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
[guía oficial](https://zod.dev/v4/changelog). La corrección de consumo de recursos puede
producir menos errores secundarios al rechazar una colección sobredimensionada: la carga
sigue rechazada y no se recorren todos sus elementos inválidos.

## Diferencias corregidas

| Diferencia | Compatibilidad aplicada |
|---|---|
| Defaults dentro de propiedades opcionales/PATCH | `optionalWithoutDefault` antepone `undefined` mediante unión y optional oficiales; `partialWithoutDefaults` conserva el objeto y su política strict/catchall. Omitido no se materializa; undefined explícito conserva su presencia y los servicios lo excluyen del merge. |
| PATCH afectados | Productos, préstamos, clientes, cajas, sucursales y tareas. No se modificó el merge ni el SQL del servicio de productos. |
| Default posterior a transformación | `prefault` conserva el parseo previo en seis flags de entorno: el texto `false` continúa siendo boolean false, sin activar funciones por truthiness. |
| Default de objeto | Dos objetos de metas usan `prefault({})` para conservar defaults de sus hijos. |
| Nómina | `workedDays` omitido mantiene el resultado anterior0: el default vacío pasa por la coerción que ya existía. No se cambia esa regla ni se crea una conversión nueva. |
| UUID | La antigua validación era el patrón hexadecimal8-4-4-4-12 sin restringir versión/variant. `guid` oficial conserva ese contrato y el mensaje `Invalid uuid`; no se acepta un identificador más amplio. |
| Fecha/hora ISO | Helper con el mismo patrón anterior de calendario/año bisiesto, precisión de minutos/segundos/fracciones y offsets con/sin dos puntos. No se reinterpretan fechas ni zonas. |
| Enteros | `refine(Number.isInteger)` conserva el rango entero anterior, sin el nuevo límite implícito de enteros seguros. Todos los min/max y los safe explícitos se conservan. No hay nuevas coerciones. |
| Records | Cuatro records de valores desconocidos reciben clave string explícita. Los nombres de Cuentas usan `partialRecord` porque el contrato previo admite un subconjunto de las claves enum. |
| Errores personalizados | `errorMap`/`required_error` pasan a la API oficial `error`, conservando los textos existentes y la distinción de campo ausente. |
| Diagnóstico de respuestas | Adaptación mínima a Zod4: `received` ya no existe; se deriva solo el tipo desde la respuesta ya parseada, sin registrar valores. Se preservan redacción/sanitización de rutas y códigos de aplicación. Ninguna regla comercial, llamada, firma o contrato AlgoBack cambia. |

Zod4 cambia nombres internos de issues y algunos mensajes técnicos predeterminados en inglés.
No se prometen bytes idénticos del formato interno de ZodError. Se mantienen400, los códigos
públicos de aplicación, las claves de campo, los mensajes personalizados y la clasificación
controlada de errores; no se exponen los objetos de entrada en diagnósticos.

## Semántica del PATCH de productos

- Nombre/descripción solamente: no altera límites de tasa, tasa sugerida, cargos, mora,
  garantías, documentos, aprobaciones, estado ni los demás términos omitidos.
- Ausente: no agrega una propiedad. `undefined` explícito: se conserva como undefined y
  el servicio existente lo excluye de la actualización.
- `null`: solo se admite donde ya era nullable; no sustituye una colección o un enum.
- Vacío: mantiene trim/coerciones/rechazos anteriores. Una descripción vacía no equivale
  a una descripción omitida; un nombre vacío sigue siendo inválido.
- Valores enviados: se validan y se aplican como antes, incluidos false, listas vacías y
  null donde corresponda. No se sustituyen por defaults.
- Versionado y metadatos de actualización/auditoría siguen la conducta previa del servicio,
  incluido su timestamp de desactivación al editar un producto ya inactivo. Esa conducta
  no se cambia en esta corrección. La comparación de columnas de negocio es exhaustiva.

## Evidencia y reproducción

`check-zod-equivalence.mjs` usa una copia aislada de fuentes y Zod3.25.76 tomada antes del
cambio. Instrumenta copias temporales para consultar también schemas locales no exportados;
no edita las fuentes de la aplicación. Carga los99 módulos de entrada originales, encuentra
764 referencias a esquemas en88 módulos y compara159.629 casos (32.079 aceptados por el original):
éxito/rechazo y todos los valores resultantes, incluidas propiedades undefined, null,
coerciones, límites, arrays, enums, identificadores y fechas. Cero diferencias y cero
fallos de carga. Es un corpus amplio de equivalencia, no una prueba formal de todos los
inputs posibles. Las rutas HTTP y factories se complementan con las suites completas.

```bash
node backend/scripts/check-zod-equivalence.mjs /tmp/algocredito-zod3-reference.<id>/backend <evidencia>
bash deployment/tests/zod-products-equivalence.test.sh /tmp/algocredito-zod3-reference.<id>/backend
```

El segundo arnés usa PostgreSQL desechable, RLS y un rol sin BYPASSRLS, ejecutando la misma
prueba HTTP/servicio/SQL/auditoría con ambas versiones. Ninguna base existente se consulta.
Los casos permanentes están en `zod-compatibility.test.ts` y `postgres-zod-products.test.ts`.
Dos comprobaciones estáticas existentes se alinean con la sintaxis GUID oficial y la línea
más larga de configuración; no se elimina ni relaja ninguna condición de negocio.

Las huellas de entrada, corpus y logs quedan en `artifacts/zod-release-2026-10-30/`;
no forman parte del runtime. La versión vulnerable solo se utiliza como referencia aislada.
