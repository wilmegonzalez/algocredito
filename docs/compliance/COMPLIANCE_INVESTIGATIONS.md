# C5 — Alertas e investigaciones

K1 de Clientes empresariales ocupa el esquema 201 en su worktree. C5 utiliza el 202 y se aplica después de 201. El trabajo de K1 permanece en su árbol.

## Operación

En **Cumplimiento → Alertas e investigaciones**, la bandeja consulta coincidencias de Screening y hallazgos definitivos de AML. Excluye las simulaciones. La clave de origen es fuente, identificador y posición de la coincidencia en Screening. Las decisiones originales de C3/C4 se muestran en la misma bandeja y siguen viviendo en su flujo original. C5 registra únicamente las asignaciones, clasificación y vínculo al expediente, sin copiar el hallazgo. Los enlaces conservan las versiones, regla, operaciones relacionadas y referencias de origen.

Un oficial puede abrir un expediente desde una alerta, agrupar otras alertas del mismo cliente o sucursal, asignar un responsable, registrar notas, adjuntar evidencias y consultar la cronología. Cada alerta pertenece como máximo a un expediente. El original se consulta con sus controles de alcance vigentes. Por ejemplo, si un perfil queda anonimizado u oculto en C3, el expediente conserva su cronología y clave de origen, pero la consulta del original respeta esa restricción.

El expediente comienza **En investigación**. Escalar, descartar, cerrar y reabrir exige una propuesta justificada y la confirmación de otro oficial habilitado con declaración de conflictos vigente. El revisor puede rechazar la propuesta y el autor puede retirarla. Escalar deja el expediente preparado para una evaluación de ROS posterior. Esta fase no genera reportes ni realiza decisiones financieras. Los plazos se fijan manualmente cuando la política permite hacerlo.

## Permisos y política institucional

| Permiso explícito | Facultad |
| --- | --- |
| `compliance.investigations.view` | Consultar bandeja, fuentes, expedientes, cronología y evidencias. |
| `compliance.investigations.manage` | Clasificar y asignar alertas, abrir casos, vincular alertas, gestionar evidencias, notas y propuestas. |
| `compliance.investigations.decide` | Confirmar o rechazar una propuesta de otra persona. |

Además de los permisos, se requiere designación C1 vigente, alcance institucional y el contexto **Todas las sucursales**. Cambiar un responsable no cambia su autorización efectiva. Owner, el puente de Admin y las personas que sean el sujeto interno o tengan un conflicto identificado con el cliente quedan fuera. La revisión comprueba de nuevo autorización y vigencia, incluida la versión exacta de la política que sustentó la propuesta. El registro de cada gestión es transaccional y de solo inserción. El archivo se valida y conserva por el servicio documental existente, con integridad SHA-256 y acceso restringido también a los metadatos.

Sin política vigente se puede abrir, asignar, anotar, vincular y documentar. La institución debe crear y aprobar de forma independiente en **Programa de cumplimiento → Políticas** el código `C5-INVESTIGATION-PROCEDURE`, categoría **Gobernanza**, con evidencia aprobatoria y vigencia. El contenido incluye `schema: "investigation-procedure-v1"`, `actions` con los códigos autorizados de `ESCALATE`, `DISMISS`, `CLOSE`, `REOPEN`, un objeto `severities` de código a nombre y `allowDeadline` booleano. Se admiten acciones y severidades vacías. No se instala ninguna política, severidad ni plazo prefijado. Las instalaciones con un solo revisor pueden documentar e investigar. Las decisiones que exigen segunda persona quedan bloqueadas hasta que exista otra elegible.

## Implementación y migración

API bajo `/api/compliance/investigations`: resumen, alertas con filtro y paginación, lectura de fuentes, expedientes y cronología. Se amplía el contrato de evidencias existente con `INVESTIGATION`. Las páginas de la bandeja y cronología usan cursores deterministas y 25 resultados. Las mutaciones usan identificadores de petición y revisión esperada con bloqueos transaccionales por expediente o alerta.

El esquema 202 añade tres tablas confidenciales, una vista con seguridad del invocador y el ámbito documental de los casos. Preflight y verificación en `database/`. La prueba integrada usa una copia de la migración 201 del worktree K1 y la secuencia 200 → 201 → 202 en PostgreSQL desechable. C6 consolidó K1 y C5 y verificó una restauración limpia v202 antes de añadir 203. Admin conserva 004 y acepta 184–202 en su contrato, sin acceso a relaciones C5 o KYB ni nuevos permisos SQL.

La confidencialidad de RLS corresponde a roles ordinarios y al runtime. El acceso a la infraestructura, roles propietarios y superusuarios sigue sujeto a custodia y controles externos a la aplicación. Un oficial libre de conflicto debe consignar al usuario interno investigado cuando esa relación no pueda deducirse del cliente. Las condiciones regulatorias y la futura integración con ROS requieren decisiones institucionales separadas.

## Evidencia local

- TypeScript del backend, `frontend verify` y comprobación de plantillas Angular sin emisión aprobados. Se conservaron advertencias ajenas al módulo.
- Unitarias focales e integridad de migraciones 18/18. PostgreSQL C5 8/8 con un runtime sin propiedad ni BYPASSRLS, incluyendo concurrencia, reintentos, revocación de política, revisión independiente, aislamiento, selección por cursor y procedencia de Screening y AML.
- Playwright contra el servidor real, con desarrollo local y datos sintéticos. Chromium 3/3 (escritorio, tableta y móvil), WebKit 1/1 (móvil). Ejercita filtros, apertura, anotación, evidencia y denegación a Owner.
- Secuencia 200 → 201 → 202, reaplicación idempotente del 202, instalación limpia temporal y restauración verificadas. Admin PostgreSQL/HTTP/CLI 35/35, custodia documental 18/18, preflight 5/5 y verificador de manifiestos 15/15.
- Para repetir PostgreSQL, ejecutar `K1_DATABASE_DIRECTORY=/ruta/local/a/K1/database bash deployment/tests/compliance-investigations-local.test.sh`. El arnés de navegador admite `LOCAL_UI_BASELINE_DIRECTORY` con el baseline temporal y usa `C5_UI_E2E=1` con `COMPLIANCE_UI_E2E=1` y `LOCAL_UI_DEVELOPMENT=1`.
- Las suites extensas financieras y las rutas históricas de instalación se reservan para consolidación. Tampoco se midió rendimiento a escala productiva.
