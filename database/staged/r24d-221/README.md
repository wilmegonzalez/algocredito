# R2.4-D · Candidato 221 de evidencia integral de extractos

Candidato de conciliación implementado, pendiente de certificación. La migración requiere 220 y se conserva en staging.
La aplicación detecta la tabla antes de usarla. El contrato activo en 217
continúa disponible. En la rama de trabajo compartida, 218 corresponde a
grupos económicos, 219 a cobertura de garantías y 220 a efectividad de cobranza.

## Implementación y permisos

| Operación | Contrato y autorización |
| --- | --- |
| Listar extractos | `GET /accounting/bank-statements?bankAccountId=…` con `accounting.view`, sucursal autorizada y alcance superior a cartera asignada. Devuelve disponibilidad y hasta 24 cabeceras. |
| Importar | `POST /accounting/bank-statements` con `accounting.view` y `accounting.journal.create`. Requiere una cuenta activa y el contexto de su sucursal. |
| Ver partidas, propuestas e historial | `GET /accounting/bank-statements/:statementId/matches` con `accounting.view` y sucursal autorizada. |
| Proponer cruce manual o automático | `POST /accounting/bank-statements/:statementId/matches` con `accounting.view` y `accounting.journal.post`. |
| Aprobar, rechazar y revertir | `POST /accounting/bank-statements/:statementId/decisions` con `accounting.view` y `accounting.period.manage`. La otra persona debe usar su propia sesión. |
| Consultar y exportar | Centro de Reportes, `bank-reconciliation`. Lectura con `reports.view` y `accounting.view`. Descarga con `reports.export` y `accounting.export`. La exportación aplica la configuración vigente de enmascarado de referencias. |

La importación aparece en Contabilidad → Registros → Operaciones → Conciliación bancaria. La operación
recibe un CSV o TSV UTF-8, delimitador explícito y nombres exactos de las columnas
de identificador, fecha, moneda, referencia, débito y crédito. El saldo por partida
es opcional. El operador indica fechas del extracto y saldos inicial y final.
El contrato admite hasta 1.000 partidas y un cuerpo JSON de hasta 100 KiB según
el límite vigente de la API. Fechas ISO y montos con dos decimales y punto.
Cada partida tiene una dirección y las fechas van en orden no descendente.
El identificador estable debe venir de la fuente. No se deduce uno de la referencia.

El 190 conserva el texto original, SHA-256, actor y cuenta bancaria. El 221
agrega configuración y partidas normalizadas, con FORCE RLS para empresa y
sucursal, auditoría transaccional y guardas de inmutabilidad. El saldo se verifica
como saldo inicial más créditos menos débitos, tanto al cierre como por fila
cuando el archivo trae saldo. Los períodos contiguos deben conservar continuidad.
La API devuelve la importación existente si coinciden archivo, interpretación
y período. La base rechaza solapamientos y colisiones de identificador con
otros extractos de esa cuenta, incluido el contrato 190.

Por cada cruce, el 221 conserva la propuesta y su selección de partidas, así
como las decisiones mediante eventos de solo adición. Cada comando requiere
UUID de idempotencia y motivo. El mismo actor y contenido pueden repetir una
solicitud. El bloqueo transaccional de la cuenta serializa el consumo y las
decisiones. FORCE RLS y las referencias por empresa impiden usar partidas de
otra empresa o sucursal. Una guarda del 141 preserva la exclusividad en ambos
flujos. Las propuestas pendientes reservan sus partidas y el rechazo o reverso
libera la reserva sin borrar eventos.

Las propuestas manuales admiten uno a uno, uno a muchos o muchos a uno. Cada
partida se consume íntegramente. La suma firmada se compara en ambas fuentes y
todas las partidas deben tener el mismo sentido. Las líneas del mayor provienen
de la cuenta contable del banco, su moneda y sucursal, y del intervalo del
extracto. Comisiones, transferencias, depósitos, retiros y reversos se cruzan
con sus líneas asentadas cuando cumplen esas condiciones. La importación y la
conciliación registran evidencia y decisiones. El mayor, Caja y Ahorros conservan
sus mecanismos de registro.

La sugerencia automática aplica cuando fecha, importe firmado y referencia
coinciden con una única línea del mayor en ambos sentidos. La referencia se
compara exactamente con el número del asiento contable. El operador envía
la coincidencia propuesta y otra persona la aprueba. Para otro tipo de
referencia o un cruce agrupado, se usa la selección manual. El buscador de
la pantalla presenta hasta 5.000 líneas del período y omite sugerencias si la
consulta supera ese límite. Cada propuesta admite hasta 50 partidas por lado.

El reporte conserva los cortes del 141 y añade estado e identificador compartido
de los vínculos 221, diferencia entre saldo del extracto y saldo del mayor y
antigüedad al fin del filtro de las partidas pendientes. PDF, XLSX y CSV consumen
la misma consulta con los permisos y columnas autorizados del reporte. Muestra
el estado vigente del vínculo. Los cortes cerrados del 141 conservan su propio
flujo de cierre. La aprobación y el reverso del 221 afectan el vínculo de la
evidencia bancaria.

## Validación y continuación

El SHA-256 del respaldo 217 en el worktree y del 219 en el worktree coordinado coincidieron. El SQL histórico canónico coincide byte por byte con la referencia de trabajo.

| Validación | Resultado |
| --- | --- |
| Backend focal, arquitectura, extractos y reportes | 33 PASS, incluidas reglas automáticas y referencias SQL. |
| Regresión completa de backend, R2.4-D.2 | 1.181 PASS, 64 FAIL de infraestructura y 275 SKIP. Las tres aserciones del control pasaron. |
| Inventario de Cuentas | 188 rutas únicas. Se verificaron los permisos y el alcance de la exportación de estados de cuenta. |
| Formatos de exportación 221 | PASS con un mismo registro sintético en PDF, Excel y CSV. Comparación con pantalla pendiente de E2E. |
| P0 de autorización HTTP | Contabilidad y Préstamos bloqueados antes de enviar solicitudes. |
| TypeScript de backend y compilador Angular | PASS. Angular muestra advertencias previas fuera del módulo. |
| Prueba Angular de Contabilidad | El bundle de prueba compiló. Karma se detuvo con `listen EPERM 127.0.0.1:9876`. |
| PostgreSQL focal y recertificación completa | No ejecutados. `initdb` falló con `shmget: Operation not permitted` en un clúster desechable. |
| E2E con API local | No ejecutado. El runner se detuvo en `initdb` antes de iniciar PostgreSQL o el navegador. |

La prueba `backend/test/postgres-integral-bank-statement.test.ts` está preparada
para un rol runtime desechable y una base adaptada a 221. Restaurar el respaldo
aprobado de 219 en un clúster nuevo, aplicar preflight, upgrade y verify de 220
y 221 en secuencia y repetir 221 para probar idempotencia. Aplicar el script de
privilegios del runtime. Ejecutar la prueba con `BANK_STATEMENT_221_TEST=1`,
`RUN_POSTGRES_TESTS=1`, `APP_TEST_DISPOSABLE_DATABASE=1` y una URL del clúster
desechable. Ejecutar después P0-1 a P0-4, PostgreSQL completo y E2E. Las guardas de duplicados del 190 y de exclusividad del 141 cambian controles protegidos dentro de la autorización. Falta verificarlos y recertificarlos.

La sesión R2.4-D.2 reprodujo el bloqueo de memoria compartida en los tres
intentos en modo desechable. Docker local denegó el acceso a su socket. Falta verificar la cadena con
PostgreSQL real, recertificar los controles protegidos del 141 y 190, validar
las exportaciones con datos poblados y verificar privilegios del runtime y del
puente Admin. La integración coordinada de 218–221 precede cualquier cambio de
baseline o versión esperada.

[Clasificación de los 67 fallos del control y resultados R2.4-D.2](VALIDACION_CONTROL.md).

El runner desechable también prepara la cadena y ejecuta el recorrido reproducible.
Usar las rutas de los worktrees coordinados para los parámetros de solo lectura.

```bash
BANK_STATEMENT_221_TEST=1 BANK_STATEMENT_220_DIR=/ruta/r24c/database/staged/r24c-220 LOCAL_UI_BASELINE_DIRECTORY=/ruta/r24b/database ACCOUNTS_INTEGRATION_UI_E2E=1 ACCOUNTS_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.bank-statement.config.ts bash deployment/tests/onboarding-local-e2e.test.sh --grep 'R2.4-D'
```

Para el recorrido PostgreSQL completo, usar la misma cadena de respaldos.

```bash
BANK_STATEMENT_221_TEST=1 BANK_STATEMENT_220_DIR=/ruta/r24c/database/staged/r24c-220 POSTGRES_TEST_BASELINE_DIRECTORY=/ruta/r24b/database bash deployment/tests/postgres-complete.test.sh
```
