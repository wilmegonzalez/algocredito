# Candidato 222 · Historial de obligaciones

Extensión autorizada de R2.4-C.2. Su preflight oficial exige el esquema 221
de R2.4-E con las tablas de cohortes 220. El artefacto 221 no estaba disponible
en los worktrees consultados. El candidato se mantiene en este directorio y
la promoción de esquema y baseline queda pendiente de integración.

El cambio guarda evidencia financiera de solo adición en las transacciones
canónicas. Cuotas, desembolsos, pagos y asignaciones conservan sus valores
de antes y después solo en los campos necesarios para el reporte. El
desembolso guarda los UUID, vencimientos y principal del calendario que
realmente se insertó, incluidos los calendarios resultantes de operaciones de
reestructuración o refinanciamiento. Se preservan los vínculos aun cuando
la FK de la asignación se convierte en NULL al sustituir la cuota. La
captura no rellena períodos anteriores a su instalación.

Los recálculos son borradores anclados a un corte cerrado, su versión
institucional y su instante de evidencia. Otra persona autorizada decide.
Un corte original o una revisión decidida se consultan sin sobrescribir sus
importes. Las revisiones globales requieren alcance institucional.

Para validar la secuencia oficial, restaurar el artefacto 221 en un clúster
desechable, ejecutar preflight, upgrade y verify 222, y aplicar los permisos
habituales de runtime. Ejecutar `postgres-report-obligation-evidence.test.ts`
con `RUN_POSTGRES_TESTS=1`, `REPORT_OBLIGATION_222_TEST=1` y
`APP_TEST_DISPOSABLE_DATABASE=1`. Para las pruebas aisladas previas se restauró
219, se aplicó 220 y se ejecutó el DDL 222 con la comprobación del predecesor
excluida en una copia temporal, sin insertar un registro 221 ficticio. El
preflight oficial se probó por separado y rechazó correctamente 220.
La evidencia de esa composición no certifica un upgrade desde 221.

[Alcance, fuentes y evidencia](../../../docs/REPORTS_R2_INSTITUTIONAL_MATRIX.md#r24-c2--evidencia-de-cuotas-y-revisiones-del-corte).
