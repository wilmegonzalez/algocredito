# Zod — corrección de seguridad y cierre local del release

30/10/2026, America/Santo_Domingo. Producto1.4.7; fuente principal179/Admin1 conservada.
Autorización exclusiva GHSA-mrhx-c7xc-m3w5 y compatibilidad de validadores protegidos.
Todo local y desechable: sin producción, PostgreSQL persistente, SQL/migraciones, datos
financieros, reglas económicas/comerciales, cambio de versión, commit, push, tag o deploy.
Se preservan los desarrollos anteriores.

## Decisión

**GO técnico local de la corrección Zod y equivalencia financiera.** Vulnerabilidad corregida,
audit0 y P0/Financial E2E recertificados. No hay incompatibilidad financiera demostrada abierta.
**GO definitivo del release: CONDICIONADO** al commit limpio autorizado y al par definitivo
verificado; el empaquetador público completo no acepta este árbol sin commit. La suite
WebKit ampliada tiene además una expectativa de menú heredada fallando, reproducida también
con Zod3, que se documenta abajo sin ocultarla ni cambiar su aserción.
**GO productivo: NO-GO**, por los requisitos operativos previos aún sin verificar.

## Versiones y validadores

Backend **3.25.76 →4.6.7**, dependencia oficial exacta con lock actualizado, sin nueva
biblioteca ni fork. No se usa el entrypoint heredado `zod/v3`. Frontend conserva su
parche4.6.7 anterior. [Aviso](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
[guía oficial de migración](https://zod.dev/v4/changelog).

- PATCH de Productos, Préstamos, Clientes, Caja, Sucursales y Agenda: helper que conserva
  propiedades omitidas/undefined sin introducir defaults o transformaciones de creación.
- Flags de configuración, defaults anidados de metas y default con coerción de nómina:
  `prefault` mantiene el parseo que hacía Zod3. No hay nuevos valores o conversiones.
- UUID: `guid` oficial conserva el patrón anterior sin imponer nuevas versiones/variant.
- Fechas: mismo calendario, precisión y offsets que el contrato anterior.
- Enteros: `Number.isInteger`, min/max y safe explícitos conservan los rangos anteriores.
- Records: clave string explícita y enum parcial donde el contrato anterior era parcial.
- Errores: API `error` con mensajes personalizados conservados; HTTP/códigos y campos de
  aplicación vigentes. Zod4 tiene algunos textos/códigos internos distintos: no se promete
  igualdad binaria de ZodError.
- Adaptación mínima de diagnóstico a la desaparición de `issue.received`: conserva solo
  el tipo, sin valores ni datos privados. No cambia una operación o contrato AlgoBack.

Lista exacta por archivo y sus huellas en el informe JSON. El contrato detallado está en
[ZOD4_SECURITY_COMPATIBILITY.md](../../backend/docs/ZOD4_SECURITY_COMPATIBILITY.md).
Los servicios/SQL de productos y los cálculos económicos no se modificaron.

## Equivalencia financiera

Referencia aislada de las fuentes y Zod3 antes de actualizar, sin `.env` ni DB existente.
Se cargaron99 módulos originales;764 referencias a esquemas en88 módulos,159.629 casos,32.079 de
ellos aceptados por el original. **159.629/159.629 equivalentes**, cero fallos de carga:
mismo éxito/rechazo y mismos valores de salida, incluidos undefined, null, vacíos,
coerciones, límites, enums, fechas, identificadores y colecciones. No es una prueba formal
para todos los inputs posibles; se complementa con las suites completas.

La misma prueba PostgreSQL real se ejecutó con3.25.76 y4.6.7: editar nombre y descripción
por HTTP llama al servicio original y compara exhaustivamente columnas de negocio antes/
después. Tasas mínima/máxima/sugerida, cargos, mora DAILY, requisitos, aprobaciones y estado
inactivo se conservan. También se verifica el incremento previo de versión, actor y dos
eventos de auditoría. Los timestamps/metadatos que el servicio ya actualizaba bajo Zod3
siguen su conducta anterior; no se cambian aprovechando esta corrección.

Los casos unitarios distinguen omitido, undefined explícito, null permitido/prohibido,
texto vacío y valores enviados como false o listas vacías. La carga de10.000 elementos
inválidos se rechaza con un solo issue en ambos runtimes extraídos, en lugar de acumular
un error por elemento. No se ejecutó ningún ataque sobre servicios existentes.

## Pruebas realizadas

| Prueba | Resultado |
|---|---|
| Referencia Zod3: nuevos casos PATCH antes de actualizar |4 PASS |
| Equivalencia diferencial |159.629 PASS;0 diferencias |
| PATCH real + PostgreSQL/RLS/auditoría con3.25.76 y4.6.7 |PASS ambos |
| PostgreSQL completo canónico |1403 PASS /0 FAIL /1 SKIP; incluye P0-1/P0-2/P0-3/P0-4 y Financial E2E |
| Suite Admin aparte, dos bases y roles reales |19/19; login/TOTP, permisos, trials, CSRF, segregación y funciones incompletas bloqueadas |
| Backend |1128 PASS /0 FAIL /221 SKIP; build PASS |
| Frontend verify:full y build |1534 PASS; tipos y arquitectura PASS |
| Admin Chromium/WebKit |10/10 con correo disabled |
| Cuentas Chromium, flujos financieros completos |3/3 escritorio/tablet/móvil; apertura, depósitos/retiros, transferencias, préstamos y débitos |
| Préstamos/recibos/responsive WebKit ampliado |34 PASS /1 FAIL /1 no ejecutado; discrepancia de menú heredada |
| Mismo caso de menú con Zod3 original |FAIL idéntico; no es regresión de Zod |
| Ensayo Admin empaquetado |31/31: instalación, update, rollback, fallos, aislamiento, backup/restore pareado y readiness público179 |
| Componente backend público oficial |Build/tests/SHA y manifiesto PASS; runtime instalado desde lock, audit0 y Zod4.6.7 efectivo |
| Validador del par |3 tests PASS, incluidos casos positivos/negativos; no equivale al par productivo definitivo |
| Guarda del empaquetador público completo |Rechazo esperado del árbol dirty; no se eludió |
| Contratos de despliegue |PASS |
| Audit omit=dev |0 avisos backend, frontend, runtime público extraído y runtime Admin extraído |

El único SKIP del runner PostgreSQL es su raíz Admin, ejecutada aparte19/19. Los221 SKIP
unitarios son las raíces PostgreSQL deshabilitadas en el runner sin DB; no se presentan
como nuevas pruebas financieras omitidas. No se eliminan casos P0 ni se relajan asserts.
Las dos comprobaciones estáticas actualizadas siguen exigiendo el schema mínimo y un
comando estricto con solo la clave idempotente: cambia la sintaxis de validación oficial.

## Salvedad de navegador existente

`frontend/e2e/access.e2e.ts:118` espera seis grupos empezando por `CARTERA`. El frontend
ya mostraba `CLIENTES Y CUENTAS` y `CRÉDITOS` antes de esta tarea. Se verifican sus fuentes
y el test sin cambios respecto a la entrada; el mismo caso falla con el backend anterior
Zod3.25.76 y el frontend actual. En WebKit las otras34 pruebas pasan; una posterior del
mismo grupo no llega a ejecutarse. No se modifica la navegación ni esa aserción dentro
del alcance exclusivo Zod. Es una expectativa heredada pendiente de alinear con el diseño
autorizado previamente; no es una incompatibilidad financiera ni un fallo de seguridad.
No se declara verde toda esa suite.

## Paquetes y límites de entrega

Candidato Admin: `1.4.7-admin-4f6df678ea2a`; componente público backend:
`1.4.7-c82144a4610b050a`. Ambos `gitDirty=true`, exclusivamente para ensayo.
Los package.json/lock de ambos runtimes son idénticos; producto1.4.7, Node24,
principal179/Admin1 y procedencia HEAD común coinciden. Se verifican SHA, contenido,
instalación de producción y dependencia efectivamente importada. El público completo y
el par definitivo siguen pendientes del commit limpio: no se fabrica una procedencia.
El paquete público175 anterior no se reemplaza ni se utiliza para este Admin.

Inventario actualizado del conjunto propuesto para commit (incluye el trabajo anterior autorizado):
[zod-release-commit-files-2026-10-30.txt](zod-release-commit-files-2026-10-30.txt).
Estado y huellas: [JSON](zod-release-closure-2026-10-30.json). Sin cambios al índice Git.
Los paquetes y logs de ensayo quedan fuera del commit en `artifacts/zod-release-2026-10-30/`.

## Pendientes productivos

No queda una autorización financiera pendiente para esta corrección, que ya fue concedida
y ejecutada. La autorización no se amplía a otras reglas, migraciones ni persistencia.
El propietario debe autorizar el commit limpio y la ventana; el desarrollador autorizado
regenerará y verificará el par definitivo. El operador/DBA debe identificar schema y
checksums productivos reales, validar ruta/preflight, respaldar y ensayar restauración.
No se proporcionó respaldo productivo: sigue PENDIENTE. Infraestructura debe activar y
verificar VPN/red autorizada, NAT/origen, TLS, Nginx/firewall IPv4/IPv6 y servicios reales.
No publicar Admin por Internet ni confundir los ensayos locales con esa validación.
SMTP disabled, aprobación documental bloqueada y MFA obligatorio se mantienen.
