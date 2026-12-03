# C4 · Monitoreo transaccional

## Operación

Abre **Cumplimiento → Monitoreo transaccional** con una designación de oficial vigente, permisos de Cumplimiento y el contexto **Todas las sucursales**. Para preparar una regla, elige las operaciones, moneda, ventana y parámetros autorizados, y documenta su fundamento. **Guardar borrador** conserva una versión inmutable. Desde **Procesamiento** se puede simular un borrador sobre un intervalo anterior a hoy. Las simulaciones quedan identificadas y fuera del historial de hallazgos.

Otra persona designada, con permiso de aprobar políticas, confirma la aprobación. La versión entra en vigor desde la fecha indicada. La programación periódica solo se ejecuta si la propia versión la autoriza. **Desactivar regla** impide que el trabajo pendiente de esa versión siga generando hallazgos y conserva el historial. La evaluación retrospectiva exige una versión aprobada e ignora los días anteriores a su vigencia.

En **Hallazgos** se consulta la regla, versión, moneda, importe, fecha operativa y operaciones que explican la detección. La revisión de falso positivo o remisión exige otra persona autorizada, justificación y declaración de conflictos. Una remisión registra la decisión. C5 conserva la responsabilidad del flujo posterior de investigación.

## Estrategias y condiciones

| Señal | Datos evaluados |
| --- | --- |
| Posible fraccionamiento | Grupo de operaciones inferiores al límite individual exclusivo, con cantidad y total mínimos autorizados en la misma ventana. |
| Actividad acumulada | Suma de operaciones seleccionadas por sujeto y moneda en la ventana. |
| Prepago inusual | Pago con clasificación canónica `PRINCIPAL_PREPAYMENT` o `PAYOFF` que alcanza el mínimo aprobado por operación. |
| Posible ordenante tercero | Depósito bancario acreditado con documentación utilizable y diferente a la asociada al cliente. Ningún valor de cajero, colector o autor de confirmación se toma como identidad del ordenante. Ausencia de documento queda como desconocida. |
| Desviación del perfil | Total superior al límite aprobado para la banda de actividad de la versión KYC aprobada y vigente en la fecha de evaluación. El parámetro debe corresponder a la moneda y ventana de la regla. |
| Aumento de actividad | Total actual comparado con el total positivo de la ventana anterior, de igual longitud. Se requieren mínimo y factor aprobados. |
| Umbral regulatorio | Importe individual o total acumulado, según lo configurado y aprobado. El producto no trae tablas de importes legales ni resuelve aplicabilidad por sí solo. |

Las ventanas usan días operativos consecutivos y cada versión usa una moneda. No se convierten monedas ni se interpreta un día operativo como una ventana móvil de 24 horas. Si una obligación requiere agregación de 24 horas exactas, conversión aprobada, otra definición de vinculación o reglas propias de un supervisor, se necesita especificación verificable y prueba de ese contrato. El alcance de C4 excluye envío y formato ROS/RTE.

## Fuentes y límites

La vista de solo lectura `compliance_aml_operations` consultada con los permisos del invocador proyecta las operaciones de negocio. El motor escribe exclusivamente en las tablas de Cumplimiento y su bitácora. El producto toma importes exactos de PostgreSQL.

- Los préstamos aportan titular y referencia. El hecho evaluable es el desembolso real; una solicitud, saldo o reestructuración interna no es un movimiento de fondos.
- Se leen pagos confirmados y su anulación, desembolsos reales, depósitos de efectivo, depósitos bancarios acreditados, retiros ejecutados, transferencias ejecutadas y entradas y salidas de Caja.
- Los asientos y las representaciones de efectivo de un depósito, retiro o desembolso ya cubierto no se agregan como operaciones nuevas. Una transferencia entre titulares aparece en el historial del emisor y del receptor. Para un mismo titular se representa una sola vez. Una salida de Caja sin titular se agrupa por sucursal y no se le atribuye un cliente.
- Un reverso conocido al inicio de la ejecución excluye el original de los acumulados. El reverso queda disponible como tipo separado cuando la política lo incluye explícitamente. Una detección previa conserva los hechos evaluados en su momento. Las ejecuciones posteriores conservan los cambios de evidencia y la revisión humana puede cerrar falsos positivos.
- La fecha de corte se aplica a la grabación registrada y a los reversos. Una operación con fecha anterior pero registrada después puede entrar al reprocesar ese intervalo. La vista no reconstruye datos de identificación que nunca se capturaron o fueron sustituidos. La regla periódica cubre al menos el intervalo entre pasadas y puede solaparse para recoger registros tardíos. Si el worker está fuera de servicio, recupera en orden los períodos de programación vencidos, con una ejecución periódica pendiente por regla.
- `subject_kind` y `subject_id` separan identidad del tipo de hecho. Esta fase interpreta clientes y sucursales. Una incorporación posterior de personas jurídicas y beneficiarios finales necesita el modelo K1/KYB y fuentes de atribución aprobadas. C4 no introduce un modelo paralelo.

## Procesamiento, seguridad y retención

La migración **200** agrega cuatro tablas de Cumplimiento y una vista sobre el esquema 199, sin sustituir migraciones ni artefactos históricos. No contiene reglas activas. El worker lee y guarda tramos de hasta 40 grupos por fecha, con cursor estable y un bloqueo por empresa para coordinar réplicas. Cada tramo registra sus hallazgos y avance en la misma transacción. Los fallos transitorios reintentan desde el cursor guardado hasta cinco intentos y muestran la siguiente fecha de intento. Una nueva evaluación manual de un trabajo agotado conserva la historia y deduplica la misma versión, grupo, día, moneda y evidencia. Cada consulta de detalle pagina las referencias completas.

El acceso reutiliza la designación C1, permisos de políticas existentes, FORCE RLS de empresa y la barrera confidencial de la base. Los perfiles limitados a cartera o sucursal no ejecutan reglas institucionales. El histórico y las decisiones quedan en registros conservados, y la bitácora C1 recibe los eventos confidenciales. El propietario sin designación y el puente Admin quedan fuera. Este control presupone que las credenciales de la aplicación y las funciones de administración de PostgreSQL tienen la custodia existente.

El cálculo no bloquea fondos, saldos, desembolsos, retiros ni pagos. Los parámetros aprobados por la institución expresan criterios de detección. Cada hallazgo requiere revisión y no acredita por sí solo lavado de activos.

## Evidencia local

- PostgreSQL focal C4 10/10. Incluye proyección nativa de Caja y un pago de préstamo, las siete estrategias, revisión independiente, simulación separada, reversos, concurrencia, deduplicación y recuperación tras un fallo al guardar y recuperación de fechas de programación vencidas. Huella de Caja igual antes y después. Se procesaron 81 sujetos y 5 122 operaciones sintéticas elegibles en tres lotes (289 ms para el cálculo en ese ensayo). La medición excluye el coste de escanear un historial productivo.
- PostgreSQL amplio inicial: 1 756 aprobadas, 5 fallos y 10 omitidas. Tres subpruebas de C1 y su suite contenedora fallaron porque la preparación de datos usaba UTC para una vigencia institucional. Una prueba HTTP de Tareas recibió una respuesta HTML 401. Se corrigió la fecha de los datos de C1 y se vinculó el arnés HTTP a IPv4 local. Las repeticiones posteriores fueron focales: C1–C4 34/34 y HTTP 1/1.
- Frontend 1 999/1 999, `npm run verify` aprobado y backend 1 203 aprobadas, 262 omitidas condicionales y 0 fallos. E2E de Cumplimiento, incluido el worker C4, Chromium 9/9 y WebKit 3/3.
- Upgrade 199 → 200, reejecución, instalación limpia y restauración verificados con PostgreSQL desechable. La instalación nueva nace vacía de reglas y hallazgos. Se verificaron 60 rutas de baseline hacia 200 con preservación de datos sintéticos, rol de aplicación restringido y rechazos de integridad. [Evidencia por origen](../../deployment/reports/baseline-compatibility-evidence-v200.json).
- Admin004 admite 184–200 y rechaza 201. Pruebas de PostgreSQL, HTTP y CLI 34/34. El puente no puede acceder a tablas, columnas ni a la vista AML. Una concesión sintética sobre la vista bloquea la activación; el aprovisionamiento del puente la retira. [Contrato de Admin](../../../algocredito-admin/docs/ADMIN_SCHEMA200_COMPATIBILITY.md).
