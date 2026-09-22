# Tasa de interés promedio ponderada de cartera

## Fórmula vigente

La vista actual usa PostgreSQL `numeric`:

```text
Σ(saldo de capital pendiente × tasa anual contractual)
────────────────────────────────────────────────────────
             Σ(saldo de capital pendiente)
```

Opcionalmente puede usarse el monto originalmente desembolsado como
ponderador. La API devuelve ambos conceptos separados y Angular solo presenta
el resultado.

## Fuente contractual y comparabilidad

- La tasa procede de `loans.annual_interest_rate`; no se consulta la tasa
  vigente del producto.
- `interest_rate_type`, `interest_rate_basis`,
  `interest_rate_periodicity`, `interest_rate_day_count`,
  `calculation_method` e `interest_rate_effective_from` documentan el término
  contractual utilizado.
- La implementación actual admite tasas fijas anualizadas.
- Amortización francesa y tasa plana permanecen en grupos distintos.
- Bases nominal anual, efectiva anual y plana anual permanecen en grupos
  distintos.
- No se convierten tasas mensuales, variables o incompatibles. Se excluyen con
  una razón visible.

## Inclusiones y exclusiones

La cartera actual incluye préstamos desembolsados con estado `DISBURSED`,
`ACTIVE` o `DEFAULTED`.

- Rechazados, cancelados y no desembolsados: excluidos.
- Pagados: excluidos por defecto.
- Pagados con ponderador original: inclusión opcional y explícita.
- Saldo cero con ponderador de capital pendiente: excluido.
- Préstamo sustituido por refinanciamiento desembolsado: excluido para evitar
  doble conteo.
- Reestructuración o refinanciamiento vigente: se utiliza el préstamo sucesor
  y sus propios términos contractuales.

## Segmentación

`GET /api/portfolio-rates/summary` admite:

- moneda;
- producto;
- cobrador;
- estado;
- riesgo;
- rango de antigüedad;
- tipo de garantía;
- rango de desembolso;
- sucursal;
- segmento guardado.

Las monedas y grupos contractuales nunca se suman entre sí.

## Historial

`portfolio_rate_snapshot_runs` y `portfolio_rate_snapshot_loans` conservan un
corte diario idempotente. La evolución mensual utiliza el último corte
disponible de cada mes. Los snapshots guardan tasa, saldo, asignación, producto,
riesgo, antigüedad, garantía, estado y motivo de exclusión.

Un filtro por segmento histórico usa la cohorte que coincide actualmente con
el segmento y lo indica expresamente. No reescribe los snapshots anteriores.

## Permisos

- Consulta: `reports.view`.
- Corte manual: `organization.manage`.
- Roles limitados por `portfolio.assigned`: solo cartera asignada.
- Toda consulta conserva tenant explícito y RLS.

## Endpoints

- `GET /api/portfolio-rates/options`
- `GET /api/portfolio-rates/summary`
- `GET /api/portfolio-rates/history`
- `POST /api/portfolio-rates/snapshots`

## Verificación

```bash
cd outputs/algocredito-database

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_036_weighted_portfolio_interest_rate.sql

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f test_portfolio_weighted_rate.sql
```

La prueba Node con PostgreSQL real cubre tasas distintas, pago parcial, moneda,
pagados, refinanciamiento, idempotencia y tenant:

```bash
cd outputs/algocredito-backend
RUN_POSTGRES_TESTS=1 node --import tsx --test \
  test/postgres-portfolio-rates.test.ts
```
