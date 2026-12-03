# Candidato 216 · Observaciones históricas de cartera

El upgrade añade tres tablas de Reportes con RLS forzado y protecciones contra
cambios, borrados y anexos posteriores a la transacción de captura. Admite el
historial actualizado 214 → 215 y un baseline limpio 215. Repetir el upgrade
conserva el ledger anterior y los registros del candidato.

El artefacto limpio se genera con `build-clean-install-backup.sh` desde una
restauración desechable del baseline 215 verificado, aplicando y sellando 216
con copia temporal del inventario canónico. El backup binario sigue el mecanismo
local de artefactos. El manifiesto principal continúa en 213 y la base local
persistente en 215.

No incluye habilitación de políticas, grupos económicos, valoración de garantías,
metodología de cobranza o cambios en el mayor ni en la conciliación. Admin004
requiere compatibilidad del contrato para promover el candidato en un par.

[Fórmulas, resultados y pendientes](../../../docs/REPORTS_R2_INSTITUTIONAL_MATRIX.md#observaciones-históricas-r23).
