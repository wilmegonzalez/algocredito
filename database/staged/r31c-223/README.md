# 223 · R3.1-C · Programación de reportes

Candidato aislado. Su preflight y upgrade exigen 222 como predecesor o 223
para repetición. Conserva los candidatos y las reservas 218–222 y no altera
el manifiesto ni la versión esperada del esquema 217.

El ensayo [report-schedules-223.test.sh](../../../deployment/tests/report-schedules-223.test.sh)
restaura una copia verificada de 217, comprueba que el migrador rechaza el
salto y prueba únicamente las nuevas estructuras de 223 en una base
desechable, con el ledger en 217. La aplicación oficial y su verificación en
la secuencia consolidada requieren un 222 auténtico y el baseline
correspondiente. El ensayo no debe usarse como procedimiento de instalación.

[Contrato y comportamiento](../../../docs/REPORTS_R31C_SCHEDULING.md).
