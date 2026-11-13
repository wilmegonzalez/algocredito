# Preparación conjunta de liberación — 2026-11-11

## Actualización de cierre de bloqueos

**GO técnico local para solicitar autorización de commit/release; NO-GO productivo.**
Se resolvieron los bloqueos de versiones y Bash: Admin1.5.2 certifica explícitamente
público1.5.3 sin incremento; el verificador conserva controles y rechaza otras
combinaciones no certificadas. Instalación oficial en Linux/Bash5.2PASS; par9/9.
Admin de ensayo contiene el contrato real184–190 y4893 hashes correctos, permanece
dirty y es rechazado por el verificador real. No se fabrica un commit limpio.
[Informe de cierre](../../../algocredito-admin/docs/RELEASE_CLOSURE_2026-11-11.md) e
[inventario exacto de34 archivos Admin](../../../algocredito-admin/docs/RELEASE_COMMIT_FILES_2026-11-11.md).
Commit autorizado, par definitivo limpio y comprobación real de ese par siguen
pendientes. Las conclusiones inferiores son el corte previo y quedan corregidas
por esta actualización en cuanto a igualdad de versiones y omisión de Bash.


## Dictamen

**GO para continuar preparación controlada; NO-GO para sellar el par definitivo
actual y NO-GO productivo.** Compatibilidad técnica Admin004/principal184–190
certificada. Impedimentos reales: versión pública1.5.3 frente a Admin1.5.2,
Admin dirty con archivos necesarios sin versionar, ausencia de par definitivo
verificado y requisitos productivos sin inspeccionar. No se cambia versión ni
se crea commit para aparentar limpieza. No se aplicaron cambios persistentes.

## Inventario real, sin asumir el estado anterior

Inventario completo y SHA-256 por archivo en
[JOINT_RELEASE_INVENTORY_2026-11-11.json](JOINT_RELEASE_INVENTORY_2026-11-11.json).
Es evidencia puntual, no una guarda técnica ni autorización para incorporar todo.

| Repositorio al inicio | Estado |
| --- | --- |
| Público | HEAD090d3549ef1d2991fa533e314ebc3e6e6348446b, limpio,1.5.3 |
| Admin | HEADd720c2e83d7586edce5aad2006e650cb1966e345,1.5.2,31 archivos pendientes |

El público ya incorporó303 archivos en su último commit: backend81, database23,
deployment19, docs10, frontend170. No son cambios pendientes; se distinguen del
estado dirty histórico. Incluye cierre187, comisión188, depósitos189, extractos190,
reportes/inactividad, UI y controles anteriores. No se reimplementaron.

Admin:6 staged,19 unstaged,1 mixto y5 no versionados. Áreas: backend11,
deployment8, docs9, frontend2, integration1. Los cinco nuevos necesarios son
`backend/src/admin/connection-target-policy.ts`,
`deployment/tests/principal-contract-preservation.test.sh`,
`docs/ADMIN_SCHEMA190_COMPATIBILITY.md`, `docs/INSTANCE_CONNECTION_REVIEW_2026-11-09.md`
y `docs/INTEGRATION_REVIEW.md`. Un commit solo con `-am` los omitiría.

Los cambios Admin se agrupan en versión1.5.1→1.5.2 preexistente, sincronización SMTP
compartida, admisión previa de destinos privados, pruebas/compositor y admisión de
schema184–190. Se preservaron staged y unstaged sin tocarlos. No se identificaron
archivos temporales, .env privados, builds o node_modules entre los archivos de
release inventariados; el escaneo acotado de claves privadas/tokens comunes no
encontró coincidencias. Esto no sustituye revisión humana de secretos arbitrarios
ni prueba que todo texto parecido a una credencial sea detectable.

Las copias runtime compartidas no se sincronizan indiscriminadamente: su procedencia
está registrada en `integration/shared-source-origin.json`. No hay dependencia
runtime entre checkouts. El compositor aislado es el mecanismo de pruebas conjunto.

## Compatibilidad y diferencias

Admin requiere su propia base004 y admite exactamente184–190. Backend, comprobador
de conexiones, estado de plataforma, helper shell y empaquetador declaran el mismo
contrato.191/unknown se deniegan; principal175 no puede instalarse como compatible.
No se amplían permisos: las cuatro tablas190 siguen inaccesibles al puente.
Los commits de repositorios independientes pueden diferir; el verificador oficial
requiere, entre otras guardas, **misma versión comercial**, schemas, runtime e
integridad compatibles. La diferencia1.5.3/1.5.2 impide el par actual.

La documentación histórica Admin contiene pasos de179,184–186 y referencias al
mismo commit del monorepo. Para el próximo runbook se deben tomar las secciones
vigentes y el contrato de repositorios independientes, sin copiar esos ejemplos
históricos literalmente. Resolver la versión de Admin requiere autorización aparte;
no cambiar automáticamente1.5.2 a1.5.3 en esta auditoría.

## Pruebas ejecutadas ahora

Logs en `artifacts/joint-release-readiness/` (ignorados por Git).

| Ejecución | Resultado y límite |
| --- | --- |
| Mismo clúster desechable/runtime: cierres, comisiones/devoluciones, depósitos/extractos, inactividad, reporte, C-07 y SoD |61PASS/0FAIL/1SKIP de volumen opcional; fixtures separadas, no un único ciclo artificial |
| Recuperación financiera con scripts oficiales |PASS;297 tablas y secuencias idénticas; documentos privados SHA intactos; replay/pending debit/intereses diferidos una sola vez; conciliación posterior; readiness200/schema190 y cuatro workers |
| Backup/restore runtime oficial |PASS; datos, ownership, ACL, RLS/policies, secuencias y conexión runtime reales |
| Artefactos y extracción |PASS; contenido exacto, determinismo, hashes y rutas peligrosas |
| Integridad de release |PASS; no compilar en servidor, preflight y permisos de dependencias |
| Backend Admin build/unit |PASS;26PASS/0FAIL/3PGSKIP condicionales |
| Preflight Admin y verificador del par |5/5 y8/8; manifiestos sintéticos, no dos paquetes reales |
| npm audit --omit=dev, backend público y Admin |0 vulnerabilidades cada uno; auditorías de locks/árboles actuales |
| install-package.test.sh |SKIP explícito: no hay Bash≥4 en este entorno; no se cuenta PASS |

El conjunto cruzado comparte PG/roles pero conserva fixtures distintas por módulo.
La recuperación sí combina préstamos, pagos, trabajos pendientes, intereses,
archivos, secuencias y conciliación. No se inventa una prueba única que ejercite
todas las funciones financieras en la misma cuenta.

## Evidencia previa reutilizada, no nueva ejecución

- Público190: PostgreSQL completo1634PASS/0FAIL/8SKIP, P0 y Financial E2E incluidos;
  runtime19011/11; backend1175PASS/247SKIP; frontend1790/1790 y build; Chromium/WebKit6/6.
- Migraciones:50 baselines140–190, historia1/2→190, matriz55/56/81/91/92/current,
  huecos/checksums/fallo SQL atómico; instalación limpia/vacía idempotente y restore.
  La matriz declarada es la de la política oficial, no todos los números enteros.
- Admin190: PG/HTTP/CLI24/24 por184–189 y25/25 en190; Linux64/64 sobre upgrade178→190
  y Admin limpio→004; UI20/20 Chromium/WebKit con HTTP simulado; builds PASS.
  MFA, SSRF, cifrado, autorización, separación y auditoría cubiertos por esas suites.

No se repiten exploraciones ni toda la batería financiera sin cambio financiero.
Los SKIP históricos no se convierten en PASS. Navegadores y frontend completos
no se reejecutaron ahora: no se cambió UI; se reutilizan los cierres indicados.
El ensayo actual del empaquetador público puede reutilizar artifacts verificados;
no implica una nueva ejecución de cada suite por mostrar las etapas de build.
Auditorías de frontend/runtimes finales de Admin y análisis universal de secretos
no ejecutados; completarlos sobre el par definitivo antes de sellarlo.

## Migraciones, respaldo y recuperación

187–190 SQL/preflight/verify y backups conservados. No se alteró ninguna migración
Admin001–004.190 es aditiva; las anteriores mantienen sus propios contratos.
Las huellas guardadas de187–190 y los catálogos certificados permiten verificar
la integridad; no se recalculan para aceptar cambios. El backup190 es ignorado
por Git: una máquina nueva necesita obtener el artefacto canónico cuyo checksum
figura en el manifiesto, o generarlo por el procedimiento oficial y verificarlo.
No asumir que un clone contiene los archivos .backup.

Upgrade/restore y rutas soportadas se reutilizan de la certificación190, además
de ejecutar ahora backup/restore financiero real. No se ensayan bases instaladas.
Antes de producción hay que descubrir el schema real: si no está soportado,
detener y evaluar su ruta, nunca saltarse preflight o inventar un baseline.

Punto de no retorno operativo: tras confirmar migraciones y, especialmente,
reabrir escritura, un rollback de binarios no deshace el schema ni las operaciones.
No hay DOWN financiero. Priorizar corrección hacia delante; solo volver al backup
previo con servicios detenidos, aprobación expresa y aceptación de la pérdida de
escrituras posteriores. Preservar conjuntamente base Admin, principal, archivos
privados, claves/perfiles cifrados y ACL, sin publicarlos.

## Empaquetado y reproducibilidad

El empaquetador oficial público encontró un commit limpio real y generó un ensayo
temporal fuera de Git: `/tmp/ac-readiness-package-guard/algocredito-1.5.3.tar.gz`.
No es un par aprobado ni una instrucción para desplegar. No se creó Git sintético.
RELEASE declara1.5.3/schema190/baseline190/Node24/090d354…/gitDirty=false.
Se verificaron los6193 hashes internos y SHA-256 externo:
`f9002a1c1f127eb7791dfe7e836fd748fd4d198df99eb3d664d9a3c027c41f6c`.
No se promete igualdad binaria entre máquinas por haber probado determinismo de
artefactos: npm/runtime/plataforma y la revisión deben quedar fijados.

El empaquetador Admin fue invocado sin bypass y **rechazó el árbol dirty** antes
de construir. No se usó --allow-dirty, --skip-tests ni credenciales reales. No hay
paquete Admin definitivo ni SHA del par. El código de ADMIN-RELEASE exige184–190,
pero eso todavía debe comprobarse en el paquete Admin sellado posterior.

## Secuencia propuesta, no ejecutada

1. Aprobar versión conjunta y revisión exacta de los31 archivos Admin; incluir los
   cinco no versionados explícitamente y revisar secretos y dependencias finales.
2. Con autorización posterior, confirmar Admin limpio con la versión decidida;
   no alterar el commit público ni reescribir migraciones para emparejarlos.
3. Generar ambos paquetes por sus empaquetadores oficiales; verificar manifiestos,
   runtime Node24/PG17, SHA-256, dependencia productiva auditada y par oficial.
4. Autorizar inspección productiva solo lectura: schema/ledger/checksums, backups,
   roles, instalación activa, espacio, TLS/VPN/red privada y servicios.
5. Preflight sin efectos, backup coordinado público/Admin/privados/claves y restore
   aislado probado. Autorizar ventana de mantenimiento y detener API/workers/Admin.
6. Migrador público oficial hasta190; Admin se mantiene004 (o upgrade oficial a004
   si el origen lo requiere). Nunca usar SQL manual para sortear incompatibilidades.
7. Instalar artefactos compatibles según `deployment/admin/README.md` vigente y
   `update.sh` público. Ejecutar verify/check-schemas/check-isolation/readiness,
   MFA y acceso privado; público funcional; trabajadores y conciliación sanos.
8. Guardar evidencias y respaldos; reabrir solo con comprobaciones aprobadas.

Rollback antes de migrar: restaurar artefactos compatibles por scripts oficiales.
Si falló SQL: mantener mantenimiento, diagnosticar migrador y su atomicidad;
no dar por revertida una cadena parcialmente aplicada. Después de migrar: comprobar
rango del release anterior; si no admite190, no activarlo. Restauración de bases
coordinada únicamente con autorización expresa; jamás rollback destructivo automático.

## Checklist de aprobación

- [x] Compatibilidad técnica Admin184–190 documentada y probada.
- [x] Integridad/recuperación financiera local y controles de acceso comprobados.
- [x] Inventario completo de pendientes y delta del commit público registrados.
- [x] Sin cambios económicos, SQL, permisos, versiones ni bases persistentes.
- [x] Versiones independientes con compatibilidad explícita certificada1.5.3/1.5.2.
- [ ] Admin revisado y confirmado limpio, incluidos archivos nuevos.
- [ ] Dos paquetes definitivos, auditorías finales, hashes y verificador real del par.
- [x] Ensayo oficial de instalación con Bash5.2, sin omisión (ver actualización).
- [ ] Estado real productivo, respaldo productivo y restore, VPN/TLS/firewall verificados.
- [ ] Ventana de mantenimiento y despliegue expresamente autorizados.

No commit/push/merge/tag/deploy. Los únicos cambios de esta revisión son este informe,
su inventario y referencias de continuidad; los builds y ensayos quedan fuera de Git.
