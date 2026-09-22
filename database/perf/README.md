# Mediciones de rendimiento

Resultados de `npm run bench:perf` (backend) sobre la empresa grande sembrada
con `algocredito_perf_seed.sql` (20 000 clientes, 30 000 préstamos, 360 000
cuotas, 168 000 pagos con distribución y recibo, 504 000 filas de auditoría),
en la misma máquina y la misma base.

- `bench-before.json`: esquema 134, código anterior a la 135. Las dos filas
  de «cartera» (2,8 y 3,1 ms) no miden nada: la empresa no tenía tramos de
  antigüedad configurados y el análisis devolvía vacío. Con tramos, la
  consulta original no terminaba en diez minutos (subconsulta correlacionada
  por cuota vencida sobre el CTE entero) y `statement_timeout` la cancelaba a
  los 15 s.
- `bench-after.json`: esquema 135 y código actual.

El análisis comparado, las causas y los criterios de crecimiento están en
`../../algocredito-backend/docs/DATABASE_PERFORMANCE.md`.
