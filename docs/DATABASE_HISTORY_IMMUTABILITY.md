# Inmutabilidad de baselines y upgrades

Regla permanente del propietario, vigente desde 2026-10-31. Fuente normativa:
[INVARIANTS — Migraciones](INVARIANTS.md#migraciones). Aplica a PostgreSQL principal
y a AlgoCrédito Admin, con sus secuencias, manifiestos y ledgers independientes.

## Cuándo queda congelada una versión

Todo baseline o upgrade creado y probado satisfactoriamente en desarrollo local
queda **INMUTABLE**. No hace falta publicarlo, desplegarlo, aplicarlo a una base
persistente ni incorporarlo a Git. También sigue vigente la protección anterior
de las versiones listas para aplicar.

La unidad congelada incluye SQL, preflight, verify, archivo de baseline,
manifiestos, checksums, metadatos y cualquier componente específico de esa
versión. Una corrección de sintaxis, compatibilidad, seguridad, idempotencia o
verificación posterior requiere una **nueva versión secuencial**; no permite
retocar la versión aprobada.

No reescribir historia, borrar o reiniciar registros de migración, modificar
checksums registrados, recalcularlos para disimular modificaciones ni realizar
rebaseline retroactivo. Un fallo posterior se informa y se corrige mediante el
siguiente upgrade; no se oculta cambiando la evidencia o relajando pruebas.

## Control obligatorio antes de editar

1. Identificar la base afectada y todos los componentes de la versión. Leer
   `PROJECT_STATE`, el contrato del módulo, los informes y pruebas locales
   disponibles y el diff existente. Git por sí solo no demuestra que algo no
   fue probado: un archivo sin commit también puede estar congelado.
2. Buscar la evidencia de instalación limpia y actualización que aprobó esa
   versión; registrar su ruta y resultado en el documento dueño. Si ya está
   aprobada o lista para aplicar, conservar sus bytes y referencias. Si no se
   puede determinar su estado, detener la edición de esa versión y aclararlo;
   no asumir que es un borrador.
3. Para cualquier ajuste posterior, elegir el siguiente número disponible en
   **esa base**, comprobando también trabajo sin commit y desarrollo paralelo.
   No reutilizar números ni renumerar versiones probadas. Una nueva migración
   necesita su preflight y verify según los contratos existentes.
4. Revisar el diff contra la referencia de la validación local, no solo contra
   HEAD. Confirmar que no se modifican, eliminan ni sustituyen componentes
   congelados. Preservar cambios ajenos; no restaurarlos ni aprobarlos por
   omisión. Si la referencia no existe o no permite demostrar integridad,
   informar esa limitación antes de certificar el cierre.
5. Conservar manifiestos y entradas históricas. Un catálogo acumulativo puede
   **añadir** la versión nueva y avanzar el destino vigente; no puede cambiar
   el nombre, contenido, checksum ni metadatos de versiones anteriores. El
   manifiesto de un paquete ya emitido permanece intacto. No confundir el
   puntero al baseline nuevo con permiso para reemplazar el baseline anterior.

Estos son controles de revisión obligatorios para agentes y mantenedores;
complementan los verificadores de integridad existentes. No crean un segundo
registro de migraciones ni certifican automáticamente versiones pendientes.

## Baselines y reconstrucciones

Generar el baseline de una versión nueva desde historia canónica en PostgreSQL
desechable. Conservar los baselines anteriores y sus referencias originales.
Una reconstrucción diagnóstica de una versión histórica solo sirve como
comparación aislada: no sustituye su artefacto, manifiesto, checksum, ledger ni
identidad en un release, aunque resulte semánticamente equivalente. No borrar
el original para permitir que un generador vuelva a escribir el mismo nombre.

Los procedimientos antiguos que describen regeneración o archivo de un baseline
sustituido no autorizan a reemitir una versión ya probada. Ante contradicción,
prevalece esta regla y se prepara una versión nueva.

## Validación obligatoria del cambio nuevo

Ejecutar los migradores oficiales y las suites pertinentes **solo en PostgreSQL
desechable**, con datos sintéticos y sin cargar credenciales persistentes:

- Instalación limpia al nuevo destino; preflight, verify y checksums correctos.
- Actualización desde las versiones anteriores soportadas y con datos previos;
  conservación del ledger, referencias y datos históricos.
- Repetición del proceso oficial sin efectos duplicados ni cambios adicionales.
- Rechazo de artefactos/ledger alterados, downgrade y rutas no soportadas.
- Para ambas bases, validar sus historias por separado y la compatibilidad del
  par de aplicaciones. No sincronizar los números de schema por conveniencia.

Reutilizar las pruebas existentes según el alcance:

```bash
# En backend/: integridad y política SQL, sin conectarse a PostgreSQL.
node --import tsx --test test/migration-integrity.test.ts test/migration-policy.test.ts

# Desde la raíz: clústeres desechables; seleccionar las suites afectadas.
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/baseline-compatibility.test.sh
(cd ../algocredito-admin && bash deployment/tests/admin-history-prefix-upgrades.test.sh)
(cd ../algocredito-admin && bash deployment/tests/admin-passkeys-migration.test.sh)
(cd ../algocredito-admin && bash deployment/tests/admin-database-separation-local.test.sh)
```

Los nombres históricos de las suites no sustituyen la revisión de su cobertura
contra el destino nuevo. Añadir pruebas de la versión siguiente cuando sean
necesarias, sin editar componentes congelados ni debilitar aserciones. Si el
cambio afecta semántica financiera protegida, necesita autorización específica
y la recertificación exigida por la política financiera.

## Evidencia de cierre y límites

En el documento del módulo registrar: versión nueva, referencia inmutable
anterior, componentes incorporados, pruebas/comandos y resultados reales,
instalación limpia, rutas de actualización, idempotencia, integridad histórica y
pendientes. Distinguir PASS, FAIL y NO EJECUTADO. Un checksum coincidente prueba
integridad respecto a una referencia, no la autorización para modificarla ni
que una prueba haya sido ejecutada.

Esta regla no autoriza migraciones, cambios de datos, commits ni despliegues.
Codex y los demás agentes trabajan exclusivamente en local: **nunca ejecutan
migraciones ni realizan cambios en producción**. La operación productiva queda
a cargo del propietario mediante el procedimiento manual autorizado.
