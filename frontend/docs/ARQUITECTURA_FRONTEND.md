# Arquitectura del frontend de AlgoCredito

El frontend es una aplicación Angular standalone organizada como monolito
modular. Esta estructura conserva las rutas y contratos HTTP existentes y
separa la presentación, la coordinación de casos de uso y el acceso a la API.

## Capas

```text
src/app/
  core/                         infraestructura global y seguridad
    http/                       cliente HTTP base e interceptores
  shared/                       elementos sin conocimiento de dominios
    models/                     contratos transversales mínimos
    services/                   capacidades del navegador reutilizables
    ui/                         componentes y directivas presentacionales
    utils/                      funciones puras de formato y presentación
  features/<dominio>/
    application/               estado coordinado de una feature, si aplica
    components/                componentes propios y reutilizables del dominio
    data-access/                clientes HTTP tipados del dominio
    domain/                     factories, mappers, validadores y reglas puras
    models/                     contratos de transporte y vista del dominio
    pages/                      contenedores enlazados a rutas
  layout/                       composición del shell autenticado
```

## Dirección de dependencias

- `core` no importa `features`.
- `shared` no conoce páginas ni clientes HTTP de dominios.
- Las dependencias entre features forman un grafo acíclico. Un contrato usado
  en ambos sentidos se mueve a `shared/models` si es realmente neutral; una
  operación permanece en el `data-access` del dominio que la posee.
- Una página puede usar `domain`, `components`, `application` y `data-access`
  de su feature, además de `core` y `shared`.
- `data-access` traduce contratos HTTP; no contiene estado visual.
- `domain` solo contiene TypeScript determinista y no ejecuta HTTP, navegación,
  diálogos ni acceso directo al DOM.
- Los componentes presentacionales reciben datos y emiten intenciones. Las
  páginas conservan coordinación, permisos visuales y efectos asíncronos.
- Angular nunca decide tenant, saldo, fecha operativa, permiso efectivo ni
  transición financiera. El backend sigue siendo la fuente de verdad. La
  simulación de un préstamo se pide a `POST /loans/simulate`; la fecha
  operativa se lee de `OperationalContextService.operationalDate()`, nunca de
  `new Date().toISOString()`.
- Contratos neutrales que usan varias features viven en `shared/models`:
  auditoría (`audit.models`), contexto y función operativa
  (`operational-context.models`), plantilla de contrato
  (`loan-contract-template.models`), contexto de sucursal y pago.

Estas reglas se validan con `npm run check:architecture`, incluida la detección
de componentes fuertemente conectados entre features.

## Estado y ciclo de vida

- Estado transversal de sesión, DPoP, sucursal y confirmaciones vive en `core`.
- Estado específico de notificaciones vive en su feature, no en `core`.
- Flujos RxJS persistentes deben usar `takeUntilDestroyed` o una limpieza
  equivalente mediante `DestroyRef`.
- Llamadas HTTP de una sola respuesta pueden finalizar naturalmente, pero sus
  efectos deben permanecer en el contenedor o facade propietario.
- `BroadcastChannel`, temporizadores, polling y recursos Blob deben liberarse
  desde servicios responsables de su ciclo de vida.

## Convenciones de componentes

- Cada componente usa archivos `.ts`, `.html` y `.scss` separados.
- Una página no contiene consultas HTTP manuales; inyecta el cliente tipado de
  su dominio.
- Formularios complejos delegan factories, normalización, payloads y validación
  determinista a `domain`.
- La lógica reutilizada por varias features entra a `shared` solo cuando no
  contiene semántica de un dominio específico.
- No crear archivos `helpers.ts`, `utils.ts` o `models.ts` globales sin un dueño
  claro. Los nombres deben expresar el caso de uso.
- No usar `any`; los datos externos desconocidos se estrechan desde `unknown`.

## Seguridad preservada

- El access token continúa únicamente en memoria.
- El refresh token continúa en cookie `HttpOnly`.
- DPoP, MFA, rotación, sesión revocable y autorización siguen centralizados en
  la infraestructura existente.
- Ocultar una acción por permisos es solo UX; el backend vuelve a autorizar.
- Los selectores de tenant y sucursal nunca constituyen autorización.
- Los mensajes visibles no exponen SQL, rutas internas, secretos ni tokens.

## Pruebas

- `domain/*.spec.ts`: reglas puras, payloads, normalización y mappers.
- `components/*.spec.ts`: accesibilidad, interacción y renderizado aislado.
- `pages/*.spec.ts`: integración del contenedor con sus clientes de dominio.
- `npm run typecheck`: aplicación con TypeScript estricto.
- `npm run typecheck:spec`: pruebas con TypeScript estricto.
- `npm run check:architecture`: límites entre capas.
- `npm test -- --watch=false --browsers=ChromeHeadless`: suite Angular.
- `npm run build -- --configuration production`: compilación desplegable.
- `npm run verify:full`: typecheck estricto sin símbolos sin uso, arquitectura,
  suite Angular completa y build de producción en una sola ejecución.
- `npx playwright test`: extremo a extremo contra backend y base reales
  (ver `e2e/README.md`), incluida la revisión responsive.

## Cómo extender un dominio

1. Añadir o ampliar sus contratos en `features/<dominio>/models`.
2. Añadir la operación HTTP en `data-access`, manteniendo el contrato actual.
3. Implementar transformaciones deterministas en `domain` y probarlas.
4. Crear un componente presentacional si existe una unidad visual reutilizable.
5. Coordinar efectos desde la página o desde `application` cuando el estado sea
   compartido dentro del dominio.
6. Mantener lazy loading y la ruta pública existente.
7. Ejecutar `npm run verify`, la suite relacionada y el build de producción.

No se debe restaurar un cliente API global ni un barrel central de todos los
modelos: ambos acoplan features no relacionadas y aumentan el tamaño de los
chunks compartidos.
