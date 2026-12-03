# Esquema 217 · integridad RLS de Reportes

217 queda reservado para esta corrección de R2.3. R2.4 conserva la siguiente
numeración disponible. El upgrade usa el enfoque de 205 con una subconsulta
escalar no correlacionada para leer y convertir `app.branch_ids` una vez por
consulta. Las dos políticas de sucursal conservan su nombre, tipo restrictivo,
roles, comando y semántica con valores ausentes. El cambio no introduce
funciones con privilegios adicionales.

El archivo original 216 conserva el reemplazo de política del mismo nombre
dentro de su bucle. El analizador de migraciones reconoce el DROP y CREATE
dinámicos únicamente si son adyacentes y coinciden el nombre, el esquema y la
variable de tabla. El caso se comprueba también en PostgreSQL por repetición.

El baseline 217 se generó con `deployment/scripts/build-baseline-from-history.sh`
y se restauró en PostgreSQL desechable. El generador ejecutó el verificador 135
original sobre el historial reconstruido. La prueba
`deployment/tests/reporting-rls-initplan.test.sh` compara lectura, escritura,
plan, datos y ledger antes y después del upgrade desde el artefacto original
216 con un runtime sin BYPASSRLS.

[Estado validado](../../../docs/PROJECT_STATE.md).
