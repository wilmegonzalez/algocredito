# R4.2-A.1 · Fundamentos administrativos de liquidación externa

Candidato de desarrollo sobre R4.2-B. El esquema 224 agrega únicamente un registro de preparación. La base persistente permanece en 217. [Arquitectura aprobable y límites](R42A_EXTERNAL_SAVINGS_INTEREST_ARCHITECTURE.md).

## Operación administrativa

| Elemento | Contrato de esta fase |
| --- | --- |
| Política | Preparación deshabilitada sin versión aprobada. Cada propuesta tiene identificador, autor, motivo y decisión independiente. La última aprobación vigente prevalece. Una versión anterior pendiente no sustituye a otra posterior ya aprobada. |
| Producto | Solo productos de captación. La versión identifica la política institucional aprobada y la modalidad propuesta. Para efectivo o banco exige referencias institucionales contable y fiscal. Se registran referencias para verificación humana. Los tipos de asiento, cuentas, tasas y vigencias fiscales requieren el acto autorizante correspondiente. |
| Solicitud | Cuenta visible y activa, modalidad heredada y rango del primer ciclo pendiente. Se vincula a la versión de producto y se guarda el conjunto de devengos 173 y su suma exacta, derivados en PostgreSQL. El ciclo debe haber terminado y sus días estar cubiertos. El dato para custodia es la referencia a la evidencia de autorización, sin copia de documentos o datos bancarios. |
| Decisión y constancia | Un revisor distinto puede aprobar o rechazar; aprobar revalida versiones y devengos. La constancia PDF de aprobación identifica el ciclo, el importe de referencia y el revisor. Su descarga es privada y auditada. Es un documento de preparación; el comprobante financiero sellado y numerado pertenece al flujo futuro. |
| Colisiones | La clave UUID recupera una propuesta idéntica. El bloqueo transaccional serializa las propuestas y las decisiones por empresa. La guarda rechaza reutilizar los mismos devengos en otra preparación activa o aprobar montos que cambiaron. Las filas decididas conservan los valores de la propuesta. |
| Fronteras | Política y producto requieren acceso institucional. Preparaciones por cuenta reutilizan permisos de lectura/escritura de la cuenta, sucursal y cartera. Efectivo y transferencia están bloqueados incluso con aprobación administrativa. |

RBAC reutiliza `accounts.view` más `accounts.interest.manage` para proponer o `accounts.interest.approve` para decidir. PostgreSQL exige identidad de actor activa y permisos efectivos para escribir, FORCE RLS de empresa/sucursal, separación por ID de usuario, FK por empresa, inmutabilidad y bloqueo de borrado o truncado. Admin004 amplía el rango candidato a 184–224; su puente y rol administrativo quedan excluidos de la tabla, columnas y rutina. No hay habilitación en un esquema inferior.

## Tratamiento en el reporte 27

La pantalla y los archivos PDF, Excel y CSV comparten el lector de devengos, reversos y acreditaciones. El pendiente al corte se calcula por moneda como devengo menos reverso de devengo, menos acreditación más reverso de acreditación. La consulta conserva los filtros de sucursal y cartera. Reserva financiera y pago externo se indican como canales no disponibles, sin importes inferidos de las preparaciones.

## Intervenciones protegidas requeridas en R4.2-A.2

1. Crear el consumo común del ciclo y una reserva financiera exclusiva. Integrar la guarda con el programa de acreditación regular, la liquidación anticipada y el cierre 173. Ambos caminos deben bloquear y revalidar los mismos devengos, con exclusión a nivel de base. Hoy 173 puede capitalizar el devengo observado en una preparación y el pago externo permanece bloqueado.
2. Incorporar el hecho contable y su compensación tras aprobar mapeos, tratamiento fiscal y fecha de reconocimiento. Usar los roles de pasivo y el motor contable canónico. Obtener autorización adicional para cualquier retención en la vía vigente de capitalización.
3. Incorporar el canal autorizado. Efectivo requiere egreso, custodia, jornada y comprobante vinculados. Transferencia requiere instrucción única, evidencia definitiva, reintentos idempotentes y conciliación.
4. Implementar autorización ejecutiva, custodia verificable y comprobante sellado. Ejecutar las regresiones protegidas de Ahorros, Caja, Contabilidad, P0 y E2E antes de considerar habilitación.

## Migración y pruebas

Preflight, upgrade y verify candidatos 224 en `database/`, con predecesor 223. Sin baseline publicado ni promoción del esquema vigente. [Resultados efectivos de pruebas](TESTING.md#r42-a1--fundamentos-administrativos).
