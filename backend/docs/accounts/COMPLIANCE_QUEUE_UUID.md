# Bandeja de cumplimiento: UUID y estado de carga —2026-11-02



## Activación local autorizada y completada —2026-11-02

El propietario autorizó expresamente principal184→185 y reinicio. Ejecutado el
migrador oficial con la cuenta migradora ya existente, sin cambiar permisos:
preflight185, upgrade185 y verify PASS; checksums históricos registrados y checksum
185 coincidentes;185/185 y cero pendientes. El respaldo se tomó con la cuenta de
backup existente, se restauró en otro cluster PostgreSQL desechable y se compararon
282 tablas/columnas/filas originales. Tras migrar, las mismas282 tablas conservaron
sus datos históricos (el nuevo ledger185 es la excepción deliberada). No se
forzaron ni corrigieron identidades, referencias, obligaciones o datos financieros.

Se detuvo el proceso público antiguo durante el mantenimiento y se arrancó la
compilación actual con su .env existente, PID14239. Readiness HTTP200 informa185/185;
salud pública200, ningún error de arranque/workers observado; socket documental
presente. Admin sigue sano HTTP200 y su schema004 no se tocó. Prueba adicional de
lectura con rol runtime, contexto de empresa y permisos OWNER obtenidos de la
membresía real: la cola devuelve1 evaluación pendiente; otras dos empresas
inspeccionadas devuelven0 real. No se crearon sesiones/tokens ni se aprobaron
expedientes. No se ha observado todavía la recarga del Safari del usuario;
la validación adicional es del servicio real y readiness, no un nuevo login web.

Evidencia privada (fuera de Git):
`~/Library/Application Support/AlgoCredito/local-maintenance-185/2026-11-02T17-36-54.323Z`:
principal184.backup, backup.sha256, history-before.json, migration.log,
verification.json y public.log. No copiar los datos ni secretos a documentación.
Comprobación inicial auxiliar tuvo dos fallos antes de migrar: el matcher omitía
el archivo antiguo upgrade_002.sql (corregido, checksum real coincide), y la cuenta
runtime no puede leer admin_integration_receipts (se usó backup; sin ampliar ACL).
No fueron contradicciones de integridad ni se forzó el migrador.

**GO técnico local de la activación.** Las restricciones anteriores sobre la base
persistente tuvieron esta excepción específica autorizada; no autoriza producción
ni otras migraciones. Se debe recargar la bandeja para que la sesión utilice el
backend nuevo. Se conserva la limitación forense: el log viejo registró400 pero
no guardó el cuerpo de esa respuesta. La fuente/servicio actuales funcionan.

## Seguimiento de la sesión local —2026-11-02

Evidencia nueva, sin modificar datos: el proceso que escucha127.0.0.1:3000 es
PID19045, iniciado el1nov17:22:36, comando `node dist/server.js` en backend/.
Su log local `public-portable-reader.log` confirma la consulta exacta de bandeja
`GET /api/clients/compliance-reviews?page=1&pageSize=20` con HTTP400 repetido.
La compilación dist actual es del2nov y no fue recargada por ese proceso Node
sin watch. Las pruebas anteriores arrancaban procesos nuevos, por eso no
validaban el proceso viejo de la sesión del usuario. Esto explica por qué los
cambios no estaban activos allí; el log no conserva el cuerpo400 original.

Consulta de metadatos local dentro de BEGIN READ ONLY/ROLLBACK: principal184.
La fuente compilada exige185. No se reinició a ciegas: fallaría la comprobación
oficial del schema. La restricción explícita del usuario «No producción ni bases
persistentes» impide aplicar185 sin autorización adicional; no se ha modificado
la base, roles, .env, migraciones ni el proceso activo.

Se repitió el ensayo oficial184→185 en PostgreSQL desechable: preflight/migrador,
replay y restore PASS;282 tablas históricas idénticas. Log:
`artifacts/compliance-uuid/local-activation-upgrade-rehearsal.log`.
Se solicitó autorización específica para respaldo/preflight/actualización local
184→185 y reinicio; respuesta pendiente. Admin004 no requiere cambio.
**NO-GO de activación en la sesión local** hasta resolver ese requisito; no
presentar el aviso genérico como una corrección del400 del backend viejo.

## Hechos y límite de atribución

La bandeja solicita `GET /api/clients/compliance-reviews?page=1&pageSize=20`.
Solo acepta search (nombre), page y pageSize; **no hay parámetro UUID** en este
endpoint. La selección opcional `?cliente=` de la navegación se usa para cargar
`GET /api/clients/:clientId/compliance-profile` y exige una referencia válida.

El mensaje literal `Invalid uuid` existe en `shared/http/request-helpers.ts`:
`z.string().guid('Invalid uuid')`. El detalle de clientes lo aplica a `req.params.id`.
Si `/clients/compliance-reviews` cae en `/clients/:id`, intenta validar literalmente
`compliance-reviews` como identificación y devuelve400. Es una colisión posible
entre ruta estática y dinámica; **no es una búsqueda por nombre que deba convertirse
en UUID**. El buscador de la cola envía search y nunca clientId.

Sin embargo, en la fuente recibida `api.routes.ts` ya montaba accountsRouter antes
de customersRouter y el primero ya declaraba la ruta estática. La ejecución
inicial con frontend/backend/PG185 desechable mostró la evaluación, permitió la
revisión y devolvió200. **No se reprodujo el400 del usuario en ese árbol.** No hay
captura de la solicitud fallida ni evidencia del proceso/artefacto que la emitió;
no se afirma que una versión antigua u otro orden estén comprobados en su sesión.

El falso cero sí se comprueba directamente: el error vaciaba data; la plantilla
usaba `!data?.items?.length` y `data?.total??0`, mostrando ausencia de pendientes
tras una respuesta fallida. Esto quedó corregido y probado con HTTP500 inducido.

## Correcciones implementadas

- customers.routes reserva la ruta estática de la cola antes de `/clients/:id`,
  con el mismo controlador y permiso `clients.compliance.view`. Se conserva el
  registro de accountsRouter para consumidores que montan ese router solo. El
  resultado ya no depende del orden relativo de montaje. No hay endpoint nuevo.
- compliance-reviews.page separa carga, error y lista vacía. Ante fallo no muestra
  contador ni ausencia de evaluaciones; muestra explicación y Reintentar. Las
  respuestas tardías conservan la protección de generación anterior.
- Un identificador inválido recibido por navegación o selección no monta el panel
  ni dispara su API; explica cómo seleccionar desde la bandeja. La comprobación
  usa el formato GUID del contrato backend, sin inventar restricciones de versión.
  La expresión original de navegación ya comprobaba ese formato: se reutilizó en
  una función común para navegación y selección, agregando feedback visible.
- Búsqueda por nombre, paginación, validación estricta backend, RLS, sucursales,
  RBAC, auditoría y revisión independiente no cambiaron. OWNER sigue sin poder
  revisar lo que preparó; una revisora independiente lo aprueba con su sesión.

Archivos: customers.routes.ts, accounts.routes.ts, compliance-reviews.page.ts;
pruebas compliance-queue-routing.test.ts y opening.e2e.ts. Sin Financial Core,
migraciones, schemas185/004, versión, bases persistentes, producción ni Git writes.

## Evidencia

En `artifacts/compliance-uuid` (ignorado):

- Chromium inicial demuestra que la fuente previa ya podía cargar y revisar.
- WebKit final2:2/2, PG real/runtime sin BYPASSRLS y frontend/backend reales.
- Chromium final2:6/6 PASS; recorrido de escritorio/tablet/móvil, búsqueda por nombre,
  consulta inicial sin filtros con total>0 y cliente persistido en items; lista
  vacía real; HTTP500 (solo para probar presentación) sin falso cero, y reintento
  contra API real. Referencia `cliente=a` no dispara lectura de ese cliente;
  revisión independiente y apertura conservan sus controles.
- PostgreSQL focal:24/24 PASS,0 FAIL/0 SKIP (`postgres.log`), incluye cola KYC,
  permisos, RLS y revisión independiente existentes.
- Backend final2:1147 PASS,225 PG condicionales omitidos; build PASS. Dos tests
  nuevos ejercen HTTP403 con permiso clients.view sin compliance.view en ambos
  órdenes de router y HTTP400 GUID estricto en `/clients/a`.
- Fallos intermedios NO contados como PASS: el test nuevo hacía una petición sin
  prueba de sesión y recibió401; se cambió a observar la petición autenticada de
  Angular. Se conservó la compatibilidad de accountsRouter aislado que exigían
  sus tests. El nuevo assert identificaba el formato UUID, cuando el contrato real
  es GUID; se ajustó a exigir GUID y el mensaje exacto, sin cambiar el validador.

Las capturas `*-05-owner-bandeja.png` y `*-05b-revision-independiente.png` muestran
una evaluación sintética persistida y su aprobación real por otra persona.

**GO técnico local de las correcciones verificadas. NO-GO para afirmar causa raíz
exacta/cierre forense del400 reportado:** falta la solicitud fallida del proceso
que lo produjo. No se declara arreglado por dejar de reproducirse. El siguiente
paso, si reaparece localmente, es conservar URL/query/status/cuerpo de esa petición
y la revisión del backend ejecutado; no consultar producción ni datos privados.
