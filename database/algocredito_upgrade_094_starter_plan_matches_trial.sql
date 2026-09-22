-- AlgoCredito 094: el plan gratuito dice lo que la prueba realmente permite.
--
-- La pantalla de Suscripción se contradecía a sí misma: el panel de consumo
-- decía «20 préstamos» —el límite que aplica el backend— y justo debajo la
-- tarjeta del plano Inicial anunciaba «Hasta 3 usuarios · 100 préstamos
-- activos», que son las cifras que quedaron en la tabla `plans` de cuando la
-- prueba era de catorce días y cien préstamos.
--
-- Se alinea la fila con la política vigente (migración 093). No cambia ningún
-- comportamiento: el plan Inicial cuesta 0, y una suscripción a precio cero
-- nunca tiene permiso de escritura fuera del período de prueba, así que estas
-- columnas solo se estaban usando para informar. Mal.
\set ON_ERROR_STOP on

BEGIN;

UPDATE plans
SET max_users = 1,
    max_active_loans = 20,
    features = jsonb_build_array(
      '7 días de prueba',
      '20 préstamos y 20 clientes',
      'Una sucursal y un solo usuario',
      'Clientes, préstamos, pagos y recibos',
      'Sin contabilidad, nómina, empleados ni mora y cobranza'
    )
WHERE code = 'STARTER';

/*
 * Los planes de pago dicen qué añaden respecto de la prueba, no «todo lo
 * anterior más cosas»: quien mira la pantalla está comparando con lo que
 * tiene ahora, que es la prueba.
 */
UPDATE plans
SET features = jsonb_build_array(
      'Sin límite de días',
      'Contabilidad, nómina y empleados',
      'Mora y cobranza con metas de cobro',
      'Varias sucursales y equipo completo',
      'Reportes avanzados y soporte prioritario'
    )
WHERE code = 'PRO';

UPDATE plans
SET features = jsonb_build_array(
      'Todo lo del plan Profesional',
      'Usuarios y préstamos ilimitados',
      'API e integraciones',
      'Soporte dedicado'
    )
WHERE code = 'BUSINESS';

INSERT INTO schema_migrations (version, name)
VALUES (94, 'starter_plan_matches_trial')
ON CONFLICT (version) DO NOTHING;

COMMIT;
