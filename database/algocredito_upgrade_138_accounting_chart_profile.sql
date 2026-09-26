-- AlgoCrédito 138: configuración contable por empresa y plan de cuentas
-- jerárquico sobre un perfil versionado.
--
-- Hasta aquí el catálogo era una lista plana sembrada por código (1100, 1200,
-- 4100…): sin clases, sin grupos, sin forma de distinguir una cuenta que
-- agrupa de una que recibe movimientos y sin ninguna configuración contable
-- de la empresa. Esta migración pone la primera fase del módulo contable:
--
--   1. Plantillas de catálogo (`accounting_chart_templates` y
--      `accounting_chart_template_accounts`): datos de referencia globales,
--      versionados por perfil y edición, inmutables. Un cambio es una edición
--      nueva, nunca una fila editada. Se siembra `RD_LENDING_SME` 2026.1: el
--      catálogo estándar de AlgoCrédito para prestamistas y financieras no
--      sujetas al catálogo regulatorio de la Superintendencia de Bancos. No es
--      un catálogo exigido por ley a toda empresa dominicana. El modelo admite
--      `CUSTOM` y `RD_SB_SUPERVISED`, pero ninguno tiene plantilla todavía.
--
--   2. Configuración contable por empresa (`accounting_settings`): perfil,
--      edición aplicada, moneda base, mes de inicio del ejercicio, marco
--      contable y su edición, zona horaria y momento de inicialización. Con
--      FORCE ROW LEVEL SECURITY, como toda tabla de la empresa.
--
--   3. El catálogo existente pasa a ser un árbol, sin tabla paralela:
--      `parent_id`, `level`, `is_system`, `accounting_profile` y
--      `currency_restriction` se añaden a `accounting_chart_of_accounts`. Las
--      columnas que ya existían conservan su papel: `account_type` es la
--      clase (1 ACTIVO … 5 GASTOS), `normal_balance` la naturaleza y
--      `allows_posting` si la cuenta es posteable. La naturaleza NO se deduce
--      de la clase: una contracuenta de activo (provisión, depreciación
--      acumulada) es de naturaleza CREDIT.
--
--   4. La base garantiza el árbol (`accounting_account_tree_guard_138`):
--      raíz por clase con su código, hijo de la misma clase que su padre,
--      padre siempre agrupador, solo hojas posteables, nivel calculado, una
--      cuenta con hijos activos no se desactiva, una cuenta con asientos no
--      deja de ser posteable, la estructura de una cuenta del sistema no
--      cambia y ninguna cuenta del sistema ni con historia se borra. La
--      restricción de moneda la comprueban las líneas, los roles y los mapeos.
--
--   5. Una sola función siembra el catálogo desde la plantilla
--      (`accounting_apply_chart_template_138`), y la usan esta migración para
--      las empresas existentes y el alta de empresas nuevas. Es determinista:
--      misma plantilla, mismo árbol. A una empresa existente no se le borra ni
--      se le renombra nada que haya personalizado: sus cuentas con código de
--      la plantilla y la misma estructura se adoptan como cuentas del sistema;
--      las que no coinciden se quedan como propias bajo la raíz de su clase.
--      Solo se renombran las dos cuentas cuyo nombre sigue siendo el que
--      sembró el alta original (1120 «Bancos», 1200 «Cartera de préstamos por
--      cobrar»).
--
-- Compatibilidad con el backend anterior durante el despliegue: una cuenta
-- creada sin padre por el código anterior se cuelga de la raíz de su clase.
--
-- Convierte datos de todas las empresas: las tablas con FORCE ROW LEVEL
-- SECURITY se suspenden mientras dura la transacción y se restablecen al
-- final (patrón de la 120). Si una empresa tuviera, con un código de grupo de
-- la plantilla, una cuenta posteable, la migración ABORTA con diagnóstico: no
-- convierte cuentas con historia en agrupadoras.
\set ON_ERROR_STOP on
BEGIN;

-- Con FORCE, el dueño ve cero filas sin `app.tenant_id` y las comprobaciones
-- de historia (líneas, mapeos, roles) darían «sin historia» en falso.
ALTER TABLE accounting_chart_of_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_entries NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_operation_mappings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_account_roles NO FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. Plantillas de catálogo: datos de referencia globales e inmutables.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_chart_templates (
  profile varchar(30) NOT NULL,
  edition varchar(20) NOT NULL,
  name varchar(140) NOT NULL,
  description varchar(1000) NOT NULL,
  default_framework varchar(30) NOT NULL,
  default_framework_edition varchar(40) NOT NULL,
  default_base_currency char(3) NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (profile, edition),
  CONSTRAINT accounting_template_profile_valid_138 CHECK (
    profile IN ('RD_LENDING_SME', 'RD_SB_SUPERVISED')
  ),
  CONSTRAINT accounting_template_edition_valid_138 CHECK (edition ~ '^[0-9]{4}\.[0-9]{1,3}$'),
  CONSTRAINT accounting_template_status_valid_138 CHECK (status IN ('ACTIVE', 'RETIRED')),
  CONSTRAINT accounting_template_framework_valid_138 CHECK (
    default_framework IN ('IFRS_FOR_SMES', 'IFRS', 'OTHER')
  ),
  CONSTRAINT accounting_template_currency_valid_138 CHECK (default_base_currency ~ '^[A-Z]{3}$')
);

CREATE TABLE IF NOT EXISTS accounting_chart_template_accounts (
  profile varchar(30) NOT NULL,
  edition varchar(20) NOT NULL,
  code varchar(20) NOT NULL,
  parent_code varchar(20),
  level smallint NOT NULL,
  name varchar(140) NOT NULL,
  account_type varchar(20) NOT NULL,
  normal_balance varchar(6) NOT NULL,
  allows_posting boolean NOT NULL,
  controlled_by varchar(20),
  currency_restriction char(3),
  -- Nombre con el que el alta anterior sembró esa cuenta. Solo si la empresa
  -- lo conserva tal cual se renombra al de la plantilla.
  legacy_name varchar(140),
  description varchar(500) NOT NULL,
  PRIMARY KEY (profile, edition, code),
  CONSTRAINT accounting_template_account_template_fk_138
    FOREIGN KEY (profile, edition)
    REFERENCES accounting_chart_templates (profile, edition) ON DELETE RESTRICT,
  CONSTRAINT accounting_template_account_parent_fk_138
    FOREIGN KEY (profile, edition, parent_code)
    REFERENCES accounting_chart_template_accounts (profile, edition, code) ON DELETE RESTRICT,
  CONSTRAINT accounting_template_account_type_valid_138 CHECK (
    account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE')
  ),
  CONSTRAINT accounting_template_account_balance_valid_138 CHECK (normal_balance IN ('DEBIT', 'CREDIT')),
  CONSTRAINT accounting_template_account_code_valid_138 CHECK (code ~ '^[0-9]{1,20}$'),
  CONSTRAINT accounting_template_account_shape_138 CHECK (
    (parent_code IS NULL AND level = 1 AND NOT allows_posting)
    OR (parent_code IS NOT NULL AND level > 1 AND code LIKE parent_code || '%' AND code <> parent_code)
  ),
  CONSTRAINT accounting_template_account_controlled_valid_138 CHECK (
    controlled_by IS NULL OR controlled_by IN ('CASH', 'LOANS', 'BANK')
  ),
  CONSTRAINT accounting_template_account_currency_valid_138 CHECK (
    currency_restriction IS NULL OR currency_restriction ~ '^[A-Z]{3}$'
  )
);

CREATE OR REPLACE FUNCTION accounting_chart_template_immutable_138() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ACCOUNTING_CHART_TEMPLATE_IMMUTABLE'
    USING ERRCODE = 'P0001',
          DETAIL = 'Una plantilla de catálogo publicada no se edita ni se borra: se publica una edición nueva.';
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS accounting_chart_template_immutable_138 ON accounting_chart_templates;
CREATE TRIGGER accounting_chart_template_immutable_138
BEFORE UPDATE OR DELETE ON accounting_chart_templates
FOR EACH ROW EXECUTE FUNCTION accounting_chart_template_immutable_138();
DROP TRIGGER IF EXISTS accounting_chart_template_account_immutable_138 ON accounting_chart_template_accounts;
CREATE TRIGGER accounting_chart_template_account_immutable_138
BEFORE UPDATE OR DELETE ON accounting_chart_template_accounts
FOR EACH ROW EXECUTE FUNCTION accounting_chart_template_immutable_138();

INSERT INTO accounting_chart_templates (
  profile, edition, name, description,
  default_framework, default_framework_edition, default_base_currency
) VALUES (
  'RD_LENDING_SME', '2026.1',
  'Prestamistas y financieras (PYME) — República Dominicana',
  'Catálogo estándar de AlgoCrédito para prestamistas y financieras no sujetas al catálogo '
  || 'regulatorio de la Superintendencia de Bancos. No es un catálogo exigido por ley a toda '
  || 'empresa dominicana: es el punto de partida que la empresa puede ampliar con sus propias cuentas.',
  'IFRS_FOR_SMES', '2015', 'DOP'
) ON CONFLICT (profile, edition) DO NOTHING;

INSERT INTO accounting_chart_template_accounts (
  profile, edition, code, parent_code, level, name, account_type, normal_balance,
  allows_posting, controlled_by, currency_restriction, legacy_name, description
)
SELECT 'RD_LENDING_SME', '2026.1', cuenta.code, cuenta.parent_code, cuenta.level, cuenta.name,
       cuenta.account_type, cuenta.normal_balance, cuenta.allows_posting, cuenta.controlled_by,
       cuenta.currency_restriction, cuenta.legacy_name, cuenta.description
  FROM (VALUES
    -- 1 ACTIVO ---------------------------------------------------------------
    ('1', NULL, 1, 'Activo', 'ASSET', 'DEBIT', false, NULL, NULL, NULL,
     'Clase 1: recursos controlados por la empresa.'),
    ('11', '1', 2, 'Efectivo y equivalentes', 'ASSET', 'DEBIT', false, NULL, NULL, NULL,
     'Efectivo en custodias, cajas y bancos.'),
    ('1100', '11', 3, 'Efectivo en bóveda', 'ASSET', 'DEBIT', true, 'CASH', NULL, NULL,
     'Efectivo bajo custodia directa de la bóveda de cada sucursal. Lo mueve solo Caja.'),
    ('1101', '11', 3, 'Caja general', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Efectivo de la empresa fuera del circuito operativo de Caja.'),
    ('1102', '11', 3, 'Caja chica', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Fondo fijo para gastos menores.'),
    ('1105', '11', 3, 'Efectivo en caja (cajero)', 'ASSET', 'DEBIT', true, 'CASH', NULL, NULL,
     'Efectivo en poder de un cajero durante su jornada. Lo mueve solo Caja.'),
    ('1108', '11', 3, 'Efectivo bajo custodia (oficial)', 'ASSET', 'DEBIT', true, 'CASH', NULL, NULL,
     'Efectivo asignado a un oficial de caja como custodia. Lo mueve solo Caja.'),
    ('1110', '11', 3, 'Efectivo en tránsito entre custodias', 'ASSET', 'DEBIT', true, 'CASH', NULL, NULL,
     'Efectivo despachado en un traspaso y todavía no recibido. Lo mueven solo los traspasos.'),
    ('1120', '11', 3, 'Bancos DOP', 'ASSET', 'DEBIT', true, 'BANK', 'DOP', 'Bancos',
     'Cuentas bancarias de la empresa en pesos dominicanos.'),
    ('1125', '11', 3, 'Bancos moneda extranjera', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Cuentas bancarias de la empresa en moneda extranjera.'),
    ('1195', '11', 3, 'Efectivo histórico sin respaldo físico', 'ASSET', 'DEBIT', true, 'CASH', NULL, NULL,
     'Saldo de cobros en efectivo anteriores al módulo de Caja, reconocido por su trámite de regularización.'),
    ('12', '1', 2, 'Cartera de préstamos', 'ASSET', 'DEBIT', false, NULL, NULL, NULL,
     'Derechos de cobro sobre los préstamos otorgados.'),
    ('1200', '12', 3, 'Principal de préstamos por cobrar', 'ASSET', 'DEBIT', true, 'LOANS', NULL,
     'Cartera de préstamos por cobrar',
     'Capital pendiente de la cartera de préstamos. Lo mueven solo los hechos de préstamos.'),
    ('1210', '12', 3, 'Intereses por cobrar', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Intereses devengados y no cobrados.'),
    ('1220', '12', 3, 'Mora por cobrar', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Mora reconocida y no cobrada.'),
    ('1230', '12', 3, 'Comisiones por cobrar', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Comisiones reconocidas y no cobradas.'),
    ('1240', '12', 3, 'Otros cargos por cobrar', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Otros cargos del préstamo reconocidos y no cobrados.'),
    ('1290', '12', 3, 'Provisión para pérdidas de crédito', 'ASSET', 'CREDIT', true, NULL, NULL, NULL,
     'Contracuenta de la cartera: estimación de pérdidas de crédito. Naturaleza acreedora.'),
    ('13', '1', 2, 'Otras cuentas por cobrar', 'ASSET', 'DEBIT', false, NULL, NULL, NULL,
     'Derechos de cobro distintos de la cartera de préstamos.'),
    ('1300', '13', 3, 'Cuentas por cobrar diversas', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Cuentas por cobrar distintas de los préstamos.'),
    ('14', '1', 2, 'Impuestos y anticipos', 'ASSET', 'DEBIT', false, NULL, NULL, NULL,
     'Impuestos pagados por adelantado y anticipos entregados.'),
    ('1400', '14', 3, 'Impuestos pagados por anticipado', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Anticipos y saldos a favor de impuestos.'),
    ('1410', '14', 3, 'Anticipos a proveedores', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Pagos entregados a proveedores antes de recibir el bien o servicio.'),
    ('15', '1', 2, 'Propiedad, planta y equipo', 'ASSET', 'DEBIT', false, NULL, NULL, NULL,
     'Activos tangibles de uso propio.'),
    ('1500', '15', 3, 'Propiedad, planta y equipo al costo', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Mobiliario, equipos, vehículos, mejoras e inmuebles al costo.'),
    ('1590', '15', 3, 'Depreciación acumulada', 'ASSET', 'CREDIT', true, NULL, NULL, NULL,
     'Contracuenta de propiedad, planta y equipo. Naturaleza acreedora.'),
    ('16', '1', 2, 'Otros activos e intangibles', 'ASSET', 'DEBIT', false, NULL, NULL, NULL,
     'Otros activos no clasificados arriba.'),
    ('1600', '16', 3, 'Otros activos', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Depósitos, gastos pagados por anticipado y otros activos.'),
    ('1610', '16', 3, 'Activos intangibles', 'ASSET', 'DEBIT', true, NULL, NULL, NULL,
     'Software, licencias y otros intangibles.'),
    -- 2 PASIVO ---------------------------------------------------------------
    ('2', NULL, 1, 'Pasivo', 'LIABILITY', 'CREDIT', false, NULL, NULL, NULL,
     'Clase 2: obligaciones de la empresa.'),
    ('21', '2', 2, 'Cuentas por pagar', 'LIABILITY', 'CREDIT', false, NULL, NULL, NULL,
     'Obligaciones con proveedores.'),
    ('2100', '21', 3, 'Cuentas por pagar a proveedores', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Facturas de proveedores pendientes de pago.'),
    ('22', '2', 2, 'Impuestos y retenciones por pagar', 'LIABILITY', 'CREDIT', false, NULL, NULL, NULL,
     'Impuestos propios y retenciones a terceros pendientes de pago.'),
    ('2200', '22', 3, 'Impuestos por pagar', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Impuestos a cargo de la empresa pendientes de pago.'),
    ('2210', '22', 3, 'Retenciones por pagar', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Retenciones practicadas a terceros pendientes de pago.'),
    ('23', '2', 2, 'Nómina, TSS y gastos acumulados', 'LIABILITY', 'CREDIT', false, NULL, NULL, NULL,
     'Obligaciones laborales y gastos devengados no pagados.'),
    ('2300', '23', 3, 'Nómina por pagar', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Neto a pagar a empleados.'),
    ('2310', '23', 3, 'Seguridad social (TSS) por pagar', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Aportes y retenciones de seguridad social pendientes de pago.'),
    ('2320', '23', 3, 'Gastos acumulados por pagar', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Gastos devengados todavía no facturados ni pagados.'),
    ('24', '2', 2, 'Financiamientos a corto plazo', 'LIABILITY', 'CREDIT', false, NULL, NULL, NULL,
     'Deuda financiera con vencimiento dentro de un año.'),
    ('2400', '24', 3, 'Préstamos y financiamientos a corto plazo', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Préstamos recibidos con vencimiento dentro de un año.'),
    ('25', '2', 2, 'Financiamientos a largo plazo', 'LIABILITY', 'CREDIT', false, NULL, NULL, NULL,
     'Deuda financiera con vencimiento mayor a un año.'),
    ('2500', '25', 3, 'Préstamos y financiamientos a largo plazo', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Préstamos recibidos con vencimiento mayor a un año.'),
    ('26', '2', 2, 'Pagos de clientes pendientes de aplicar', 'LIABILITY', 'CREDIT', false, NULL, NULL, NULL,
     'Dinero recibido de clientes todavía no aplicado a un préstamo.'),
    ('2600', '26', 3, 'Pagos recibidos por aplicar', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Pagos de clientes recibidos y pendientes de aplicación.'),
    ('29', '2', 2, 'Otros pasivos', 'LIABILITY', 'CREDIT', false, NULL, NULL, NULL,
     'Otras obligaciones.'),
    ('2900', '29', 3, 'Otros pasivos', 'LIABILITY', 'CREDIT', true, NULL, NULL, NULL,
     'Obligaciones no clasificadas arriba.'),
    -- 3 PATRIMONIO -----------------------------------------------------------
    ('3', NULL, 1, 'Patrimonio', 'EQUITY', 'CREDIT', false, NULL, NULL, NULL,
     'Clase 3: participación de los propietarios.'),
    ('31', '3', 2, 'Capital y aportes', 'EQUITY', 'CREDIT', false, NULL, NULL, NULL,
     'Capital aportado por los propietarios.'),
    ('3100', '31', 3, 'Capital suscrito y pagado', 'EQUITY', 'CREDIT', true, NULL, NULL, NULL,
     'Capital aportado por los socios o el propietario.'),
    ('3110', '31', 3, 'Aportes para futuras capitalizaciones', 'EQUITY', 'CREDIT', true, NULL, NULL, NULL,
     'Aportes recibidos pendientes de formalizarse como capital.'),
    ('32', '3', 2, 'Reservas', 'EQUITY', 'CREDIT', false, NULL, NULL, NULL,
     'Utilidades apartadas por decisión de los propietarios o por sus estatutos.'),
    ('3200', '32', 3, 'Reservas', 'EQUITY', 'CREDIT', true, NULL, NULL, NULL,
     'Reservas de utilidades.'),
    ('33', '3', 2, 'Resultados acumulados', 'EQUITY', 'CREDIT', false, NULL, NULL, NULL,
     'Resultados de ejercicios anteriores no distribuidos.'),
    ('3300', '33', 3, 'Resultados acumulados', 'EQUITY', 'CREDIT', true, NULL, NULL, NULL,
     'Utilidades o pérdidas de ejercicios anteriores.'),
    ('34', '3', 2, 'Resultado del ejercicio', 'EQUITY', 'CREDIT', false, NULL, NULL, NULL,
     'Resultado del ejercicio en curso al cierre.'),
    ('3400', '34', 3, 'Resultado del ejercicio', 'EQUITY', 'CREDIT', true, NULL, NULL, NULL,
     'Utilidad o pérdida del ejercicio trasladada al cierre.'),
    -- 4 INGRESOS -------------------------------------------------------------
    ('4', NULL, 1, 'Ingresos', 'INCOME', 'CREDIT', false, NULL, NULL, NULL,
     'Clase 4: ingresos de la empresa.'),
    ('41', '4', 2, 'Ingresos por intereses', 'INCOME', 'CREDIT', false, NULL, NULL, NULL,
     'Intereses de la cartera de préstamos.'),
    ('4100', '41', 3, 'Ingresos por intereses', 'INCOME', 'CREDIT', true, NULL, NULL, NULL,
     'Interés de los préstamos.'),
    ('42', '4', 2, 'Ingresos por mora', 'INCOME', 'CREDIT', false, NULL, NULL, NULL,
     'Penalidades por atraso.'),
    ('4200', '42', 3, 'Ingresos por mora', 'INCOME', 'CREDIT', true, NULL, NULL, NULL,
     'Penalidad por atraso sobre cuotas vencidas.'),
    ('43', '4', 2, 'Comisiones y cargos financieros', 'INCOME', 'CREDIT', false, NULL, NULL, NULL,
     'Comisiones y cargos de los préstamos.'),
    ('4300', '43', 3, 'Ingresos por cargos y comisiones', 'INCOME', 'CREDIT', true, NULL, NULL, NULL,
     'Cargos y comisiones del producto.'),
    ('44', '4', 2, 'Recuperaciones de créditos castigados', 'INCOME', 'CREDIT', false, NULL, NULL, NULL,
     'Cobros de créditos previamente castigados.'),
    ('4400', '44', 3, 'Recuperaciones de créditos castigados', 'INCOME', 'CREDIT', true, NULL, NULL, NULL,
     'Importes recuperados de créditos castigados.'),
    ('45', '4', 2, 'Otros ingresos operacionales', 'INCOME', 'CREDIT', false, NULL, NULL, NULL,
     'Ingresos de la operación distintos de intereses, mora y comisiones.'),
    ('4500', '45', 3, 'Otros ingresos operacionales', 'INCOME', 'CREDIT', true, NULL, NULL, NULL,
     'Otros ingresos de la operación.'),
    ('49', '4', 2, 'Otros ingresos y diferencias de cambio', 'INCOME', 'CREDIT', false, NULL, NULL, NULL,
     'Ingresos no operacionales.'),
    ('4900', '49', 3, 'Ingresos por sobrantes de caja', 'INCOME', 'CREDIT', true, NULL, NULL, NULL,
     'Efectivo hallado de más en un cuadre o arqueo.'),
    ('4910', '49', 3, 'Diferencias de cambio', 'INCOME', 'CREDIT', true, NULL, NULL, NULL,
     'Ganancias por diferencia en cambio de moneda.'),
    ('4990', '49', 3, 'Otros ingresos', 'INCOME', 'CREDIT', true, NULL, NULL, NULL,
     'Ingresos no operacionales no clasificados arriba.'),
    -- 5 GASTOS ---------------------------------------------------------------
    ('5', NULL, 1, 'Gastos', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Clase 5: gastos de la empresa.'),
    ('51', '5', 2, 'Pérdidas y provisiones de crédito', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Deterioro y pérdidas de la cartera.'),
    ('5100', '51', 3, 'Gasto por provisión para pérdidas de crédito', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Constitución de la estimación de pérdidas de crédito.'),
    ('5110', '51', 3, 'Pérdidas por créditos incobrables', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Créditos castigados no cubiertos por la provisión.'),
    ('52', '5', 2, 'Gastos de personal', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Remuneraciones y cargas sociales.'),
    ('5200', '52', 3, 'Sueldos, salarios y beneficios', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Remuneraciones del personal.'),
    ('5210', '52', 3, 'Aportes patronales a la seguridad social', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Contribuciones a cargo del empleador.'),
    ('53', '5', 2, 'Gastos administrativos', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Gastos generales de administración.'),
    ('5300', '53', 3, 'Gastos administrativos', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Alquiler, servicios, materiales y otros gastos de administración.'),
    ('54', '5', 2, 'Gastos legales y de cobranza', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Gestión legal y de cobro de la cartera.'),
    ('5400', '54', 3, 'Gastos legales y de cobranza', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Honorarios legales, notariales y de cobranza.'),
    ('55', '5', 2, 'Tecnología y servicios', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Software, comunicaciones y servicios contratados.'),
    ('5500', '55', 3, 'Tecnología y servicios', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Suscripciones, comunicaciones y servicios profesionales.'),
    ('56', '5', 2, 'Gastos financieros', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Costo del financiamiento y de los servicios bancarios.'),
    ('5600', '56', 3, 'Intereses y comisiones bancarias', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Intereses de financiamientos recibidos y comisiones bancarias.'),
    ('57', '5', 2, 'Depreciación y amortización', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Consumo de activos de largo plazo.'),
    ('5700', '57', 3, 'Depreciación y amortización', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Depreciación de propiedad, planta y equipo y amortización de intangibles.'),
    ('58', '5', 2, 'Impuestos y tasas', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Impuestos, tasas y contribuciones a cargo de la empresa.'),
    ('5800', '58', 3, 'Impuestos y tasas', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Impuestos no recuperables, tasas y contribuciones.'),
    ('59', '5', 2, 'Otros gastos', 'EXPENSE', 'DEBIT', false, NULL, NULL, NULL,
     'Gastos no clasificados arriba.'),
    ('5900', '59', 3, 'Gastos por faltantes de caja', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Efectivo faltante en un cuadre o arqueo, ya aprobado.'),
    ('5990', '59', 3, 'Otros gastos', 'EXPENSE', 'DEBIT', true, NULL, NULL, NULL,
     'Gastos no clasificados arriba.')
  ) AS cuenta(code, parent_code, level, name, account_type, normal_balance, allows_posting,
              controlled_by, currency_restriction, legacy_name, description)
 ORDER BY cuenta.level, cuenta.code
ON CONFLICT (profile, edition, code) DO NOTHING;

-- La plantilla es coherente consigo misma antes de aplicarse a nadie: el
-- nivel es el del padre más uno, la clase es la del padre y todo padre es
-- agrupador.
DO $$
DECLARE
  errores int;
BEGIN
  SELECT count(*) INTO errores
    FROM accounting_chart_template_accounts hijo
    JOIN accounting_chart_template_accounts padre
      ON padre.profile = hijo.profile AND padre.edition = hijo.edition
     AND padre.code = hijo.parent_code
   WHERE hijo.level <> padre.level + 1
      OR hijo.account_type <> padre.account_type
      OR padre.allows_posting;
  IF errores > 0 THEN
    RAISE EXCEPTION 'La plantilla RD_LENDING_SME 2026.1 es incoherente (% cuentas).', errores;
  END IF;
  SELECT count(*) INTO errores
    FROM accounting_chart_template_accounts
   WHERE parent_code IS NULL
     AND code <> CASE account_type WHEN 'ASSET' THEN '1' WHEN 'LIABILITY' THEN '2'
                   WHEN 'EQUITY' THEN '3' WHEN 'INCOME' THEN '4' ELSE '5' END;
  IF errores > 0 THEN
    RAISE EXCEPTION 'La plantilla tiene raíces con un código distinto al de su clase.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Configuración contable por empresa.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounting_settings (
  tenant_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  accounting_profile varchar(30) NOT NULL,
  template_edition varchar(20),
  base_currency char(3) NOT NULL,
  fiscal_year_start_month smallint NOT NULL DEFAULT 1,
  accounting_framework varchar(30) NOT NULL,
  accounting_framework_edition varchar(40) NOT NULL,
  timezone varchar(80) NOT NULL,
  initialized_at timestamptz,
  initialized_by uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by uuid,
  CONSTRAINT accounting_settings_profile_valid_138 CHECK (
    accounting_profile IN ('RD_LENDING_SME', 'RD_SB_SUPERVISED', 'CUSTOM')
  ),
  CONSTRAINT accounting_settings_template_shape_138 CHECK (
    (accounting_profile = 'CUSTOM' AND template_edition IS NULL)
    OR (accounting_profile <> 'CUSTOM' AND template_edition IS NOT NULL)
  ),
  CONSTRAINT accounting_settings_template_fk_138
    FOREIGN KEY (accounting_profile, template_edition)
    REFERENCES accounting_chart_templates (profile, edition) ON DELETE RESTRICT,
  CONSTRAINT accounting_settings_currency_valid_138 CHECK (base_currency ~ '^[A-Z]{3}$'),
  CONSTRAINT accounting_settings_fiscal_month_valid_138 CHECK (
    fiscal_year_start_month BETWEEN 1 AND 12
  ),
  CONSTRAINT accounting_settings_framework_valid_138 CHECK (
    accounting_framework IN ('IFRS_FOR_SMES', 'IFRS', 'OTHER')
  ),
  CONSTRAINT accounting_settings_framework_edition_valid_138 CHECK (
    length(btrim(accounting_framework_edition)) BETWEEN 1 AND 40
  ),
  CONSTRAINT accounting_settings_initialized_shape_138 CHECK (
    (initialized_at IS NULL AND initialized_by IS NULL)
    OR (initialized_at IS NOT NULL AND initialized_by IS NOT NULL)
  )
);

ALTER TABLE accounting_settings ENABLE ROW LEVEL SECURITY;
-- FORCE al final de la migración, después de convertir las empresas.
DROP POLICY IF EXISTS tenant_isolation ON accounting_settings;
CREATE POLICY tenant_isolation ON accounting_settings
  USING (tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid));

/*
 * La configuración no se borra y lo que describe la historia contable no
 * cambia bajo ella: el perfil y la edición aplicada quedan fijos al
 * inicializar; la moneda base y la zona horaria, desde el primer asiento. El
 * marco contable, su edición y el mes de inicio del ejercicio siguen siendo
 * editables (no reinterpretan ningún asiento: todavía no hay ejercicios
 * cerrados como entidad).
 */
CREATE OR REPLACE FUNCTION accounting_settings_guard_138() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_CANNOT_BE_DELETED' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'ACCOUNTING_TIMEZONE_INVALID'
      USING ERRCODE = 'P0001', DETAIL = 'Zona horaria desconocida: ' || NEW.timezone;
  END IF;
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.initialized_at IS NOT NULL AND (
       NEW.accounting_profile IS DISTINCT FROM OLD.accounting_profile
       OR NEW.template_edition IS DISTINCT FROM OLD.template_edition
       OR NEW.initialized_at IS DISTINCT FROM OLD.initialized_at
       OR NEW.initialized_by IS DISTINCT FROM OLD.initialized_by
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_LOCKED'
      USING ERRCODE = 'P0001',
            DETAIL = 'El perfil contable y la edición aplicada no cambian después de inicializar.';
  END IF;
  IF (NEW.base_currency IS DISTINCT FROM OLD.base_currency
      OR NEW.timezone IS DISTINCT FROM OLD.timezone)
     AND EXISTS (
       SELECT 1 FROM public.accounting_journal_entries
        WHERE tenant_id = OLD.tenant_id
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_LOCKED'
      USING ERRCODE = 'P0001',
            DETAIL = 'La moneda base y la zona horaria no cambian cuando ya hay asientos.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS accounting_settings_guard_138 ON accounting_settings;
CREATE TRIGGER accounting_settings_guard_138
BEFORE INSERT OR UPDATE OR DELETE ON accounting_settings
FOR EACH ROW EXECUTE FUNCTION accounting_settings_guard_138();

-- ---------------------------------------------------------------------------
-- 3. El catálogo pasa a ser un árbol.
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_chart_of_accounts ADD COLUMN IF NOT EXISTS parent_id uuid;
ALTER TABLE accounting_chart_of_accounts ADD COLUMN IF NOT EXISTS level smallint;
ALTER TABLE accounting_chart_of_accounts
  ADD COLUMN IF NOT EXISTS is_system boolean NOT NULL DEFAULT false;
ALTER TABLE accounting_chart_of_accounts
  ADD COLUMN IF NOT EXISTS accounting_profile varchar(30) NOT NULL DEFAULT 'CUSTOM';
ALTER TABLE accounting_chart_of_accounts ADD COLUMN IF NOT EXISTS currency_restriction char(3);

ALTER TABLE accounting_chart_of_accounts DROP CONSTRAINT IF EXISTS accounting_account_parent_fk_138;
-- NO ACTION (no RESTRICT): se comprueba al final de la sentencia, así que el
-- vaciado administrativo de una empresa de pruebas puede borrar padre e hijo
-- en la misma sentencia. Borrar una cuenta con hijos lo impide antes la
-- guarda, con su propio código.
ALTER TABLE accounting_chart_of_accounts
  ADD CONSTRAINT accounting_account_parent_fk_138
    FOREIGN KEY (tenant_id, parent_id)
    REFERENCES accounting_chart_of_accounts (tenant_id, id) ON DELETE NO ACTION;
ALTER TABLE accounting_chart_of_accounts DROP CONSTRAINT IF EXISTS accounting_account_profile_valid_138;
ALTER TABLE accounting_chart_of_accounts
  ADD CONSTRAINT accounting_account_profile_valid_138 CHECK (
    accounting_profile IN ('RD_LENDING_SME', 'RD_SB_SUPERVISED', 'CUSTOM')
  );
ALTER TABLE accounting_chart_of_accounts DROP CONSTRAINT IF EXISTS accounting_account_currency_valid_138;
ALTER TABLE accounting_chart_of_accounts
  ADD CONSTRAINT accounting_account_currency_valid_138 CHECK (
    currency_restriction IS NULL OR currency_restriction ~ '^[A-Z]{3}$'
  );

CREATE INDEX IF NOT EXISTS accounting_accounts_by_parent_138
  ON accounting_chart_of_accounts (tenant_id, parent_id);

-- Código de la raíz de cada clase: 1 ACTIVO … 5 GASTOS.
CREATE OR REPLACE FUNCTION accounting_class_root_code_138(p_account_type varchar)
RETURNS varchar AS $$
  SELECT CASE p_account_type
           WHEN 'ASSET' THEN '1' WHEN 'LIABILITY' THEN '2' WHEN 'EQUITY' THEN '3'
           WHEN 'INCOME' THEN '4' WHEN 'EXPENSE' THEN '5'
         END::varchar;
$$ LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp;

/*
 * La forma del árbol la garantiza la base, no quien escribe.
 */
CREATE OR REPLACE FUNCTION accounting_account_tree_guard_138() RETURNS trigger AS $$
DECLARE
  raiz varchar(20);
  padre record;
  plantilla record;
  ajuste record;
  tiene_hijos boolean;
  con_historia boolean;
BEGIN
  raiz := public.accounting_class_root_code_138(NEW.account_type);

  -- Compatibilidad: una cuenta creada sin padre (backend anterior) cuelga de
  -- la raíz de su clase.
  IF TG_OP = 'INSERT' AND NEW.parent_id IS NULL AND NEW.code <> raiz THEN
    SELECT id INTO NEW.parent_id FROM public.accounting_chart_of_accounts
     WHERE tenant_id = NEW.tenant_id AND code = raiz AND parent_id IS NULL;
    IF NEW.parent_id IS NULL THEN
      RAISE EXCEPTION 'ACCOUNTING_CHART_NOT_INITIALIZED'
        USING ERRCODE = 'P0001',
              DETAIL = 'La empresa no tiene la raíz de la clase ' || raiz || ' en su plan de cuentas.';
    END IF;
  END IF;

  IF NEW.parent_id IS NULL THEN
    -- Raíz de clase: una por clase, con su código, agrupadora y activa.
    IF NEW.code <> raiz OR NEW.allows_posting THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_PARENT_REQUIRED'
        USING ERRCODE = 'P0001',
              DETAIL = 'Solo la raíz de cada clase (1 a 5) no tiene padre, y no es posteable.';
    END IF;
    IF NOT NEW.is_active THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED'
        USING ERRCODE = 'P0001', DETAIL = 'La raíz de una clase no se desactiva.';
    END IF;
    NEW.level := 1;
  ELSE
    SELECT id, code, level, account_type, allows_posting, is_active INTO padre
      FROM public.accounting_chart_of_accounts
     WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id;
    IF padre.id IS NULL THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_PARENT_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;
    IF padre.id = NEW.id THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_PARENT_INVALID' USING ERRCODE = 'P0001';
    END IF;
    IF padre.allows_posting THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_PARENT_POSTABLE'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || padre.code || ' es posteable: no puede tener subcuentas.';
    END IF;
    IF padre.account_type <> NEW.account_type THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_CLASS_MISMATCH'
        USING ERRCODE = 'P0001',
              DETAIL = 'Una subcuenta pertenece a la misma clase que su cuenta padre ' || padre.code || '.';
    END IF;
    IF NEW.is_active AND NOT padre.is_active THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_PARENT_INACTIVE'
        USING ERRCODE = 'P0001', DETAIL = 'La cuenta padre ' || padre.code || ' está inactiva.';
    END IF;
    NEW.level := padre.level + 1;
    IF NEW.level > 10 THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_TOO_DEEP' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.accounting_chart_of_accounts
       WHERE tenant_id = OLD.tenant_id AND parent_id = OLD.id
    ) INTO tiene_hijos;
    SELECT EXISTS (
      SELECT 1 FROM public.accounting_journal_lines
       WHERE tenant_id = OLD.tenant_id AND account_id = OLD.id
    ) INTO con_historia;

    -- Cambiar de padre: solo una cuenta propia sin subcuentas. La primera
    -- asignación (OLD.parent_id nulo, al convertir el catálogo plano) es la
    -- única excepción para una cuenta del sistema.
    IF OLD.parent_id IS NOT NULL AND NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
      IF OLD.is_system THEN
        RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED'
          USING ERRCODE = 'P0001',
                DETAIL = 'La cuenta ' || OLD.code || ' es del sistema: su lugar en el catálogo no cambia.';
      END IF;
      IF tiene_hijos THEN
        RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_HAS_CHILDREN'
          USING ERRCODE = 'P0001',
                DETAIL = 'La cuenta ' || OLD.code || ' tiene subcuentas: no se mueve.';
      END IF;
    END IF;
    IF tiene_hijos AND NEW.account_type <> OLD.account_type THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_HAS_CHILDREN'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || OLD.code || ' tiene subcuentas: su clase no cambia.';
    END IF;

    -- Solo las hojas son posteables.
    IF NEW.allows_posting AND NOT OLD.allows_posting AND tiene_hijos THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_HAS_CHILDREN'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || OLD.code || ' tiene subcuentas: no puede ser posteable.';
    END IF;
    IF OLD.allows_posting AND NOT NEW.allows_posting THEN
      IF con_historia THEN
        RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_HISTORY_LOCKED'
          USING ERRCODE = 'P0001',
                DETAIL = 'La cuenta ' || OLD.code || ' tiene asientos: sigue siendo posteable.';
      END IF;
      IF EXISTS (
           SELECT 1 FROM public.accounting_operation_mappings
            WHERE tenant_id = OLD.tenant_id AND status = 'ACTIVE'
              AND (debit_account_id = OLD.id OR credit_account_id = OLD.id)
         ) OR EXISTS (
           SELECT 1 FROM public.accounting_account_roles
            WHERE tenant_id = OLD.tenant_id AND status = 'ACTIVE' AND account_id = OLD.id
         ) THEN
        RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_IN_USE'
          USING ERRCODE = 'P0001',
                DETAIL = 'La cuenta ' || OLD.code || ' la usa un mapeo o un rol activo.';
      END IF;
    END IF;

    -- Una agrupadora con subcuentas activas no se desactiva.
    IF OLD.is_active AND NOT NEW.is_active AND EXISTS (
         SELECT 1 FROM public.accounting_chart_of_accounts
          WHERE tenant_id = OLD.tenant_id AND parent_id = OLD.id AND is_active
       ) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_HAS_ACTIVE_CHILDREN'
        USING ERRCODE = 'P0001',
              DETAIL = 'Desactiva primero las subcuentas de ' || OLD.code || '.';
    END IF;

    -- Una cuenta del sistema no deja de serlo, y su estructura no cambia.
    IF OLD.is_system AND NOT NEW.is_system THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.is_system AND (
         NEW.code <> OLD.code
         OR NEW.account_type <> OLD.account_type
         OR NEW.normal_balance <> OLD.normal_balance
         OR NEW.allows_posting <> OLD.allows_posting
         OR NEW.controlled_by IS DISTINCT FROM OLD.controlled_by
         OR NEW.accounting_profile <> OLD.accounting_profile
         OR NEW.currency_restriction IS DISTINCT FROM OLD.currency_restriction
       ) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || OLD.code || ' es del sistema: solo su nombre, su '
                       || 'descripción y su estado se editan.';
    END IF;
    IF NOT OLD.is_system AND NEW.accounting_profile <> OLD.accounting_profile
       AND NOT NEW.is_system THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Una cuenta del sistema lo es porque la plantilla de la empresa la define
  -- así, con la misma clase, naturaleza y posteo.
  IF NEW.is_system AND (TG_OP = 'INSERT' OR NOT OLD.is_system) THEN
    SELECT accounting_profile, template_edition INTO ajuste
      FROM public.accounting_settings WHERE tenant_id = NEW.tenant_id;
    SELECT * INTO plantilla FROM public.accounting_chart_template_accounts
     WHERE profile = ajuste.accounting_profile AND edition = ajuste.template_edition
       AND code = NEW.code;
    IF plantilla.code IS NULL
       OR plantilla.account_type <> NEW.account_type
       OR plantilla.normal_balance <> NEW.normal_balance
       OR plantilla.allows_posting <> NEW.allows_posting
       OR NEW.accounting_profile <> ajuste.accounting_profile THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_INVALID'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || NEW.code || ' no corresponde a la plantilla de la empresa.';
    END IF;
  ELSIF NOT NEW.is_system AND NEW.accounting_profile <> 'CUSTOM' THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_INVALID'
      USING ERRCODE = 'P0001', DETAIL = 'Una cuenta propia de la empresa es de perfil CUSTOM.';
  END IF;

  -- La restricción de moneda no contradice la historia ni la configuración.
  IF NEW.currency_restriction IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.currency_restriction IS DISTINCT FROM OLD.currency_restriction) THEN
    IF NOT NEW.allows_posting THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_CURRENCY_CONFLICT'
        USING ERRCODE = 'P0001', DETAIL = 'Solo una cuenta posteable restringe su moneda.';
    END IF;
    IF TG_OP = 'UPDATE' AND (
         EXISTS (
           SELECT 1 FROM public.accounting_journal_lines linea
             JOIN public.accounting_journal_entries asiento
               ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
            WHERE linea.tenant_id = OLD.tenant_id AND linea.account_id = OLD.id
              AND asiento.currency <> NEW.currency_restriction
         )
         OR EXISTS (
           SELECT 1 FROM public.accounting_operation_mappings
            WHERE tenant_id = OLD.tenant_id AND status = 'ACTIVE'
              AND (debit_account_id = OLD.id OR credit_account_id = OLD.id)
              AND currency <> NEW.currency_restriction
         )
         OR EXISTS (
           SELECT 1 FROM public.accounting_account_roles
            WHERE tenant_id = OLD.tenant_id AND status = 'ACTIVE' AND account_id = OLD.id
              AND currency <> NEW.currency_restriction
         )
       ) THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_CURRENCY_CONFLICT'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || OLD.code || ' ya tiene movimientos, mapeos o roles en otra moneda.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS accounting_account_tree_guard_138 ON accounting_chart_of_accounts;
CREATE TRIGGER accounting_account_tree_guard_138
BEFORE INSERT OR UPDATE ON accounting_chart_of_accounts
FOR EACH ROW EXECUTE FUNCTION accounting_account_tree_guard_138();

/*
 * Borrar: solo una cuenta propia, sin subcuentas, sin asientos y sin ningún
 * mapeo ni rol (tampoco retirado: son historia de la configuración). La 120
 * ya rechazaba borrar una cuenta con asientos; aquí se añade el resto con su
 * propio código en vez del error de clave foránea.
 */
CREATE OR REPLACE FUNCTION accounting_account_delete_guard_138() RETURNS trigger AS $$
BEGIN
  IF OLD.is_system THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || OLD.code || ' es del sistema: no se borra.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.accounting_chart_of_accounts
        WHERE tenant_id = OLD.tenant_id AND parent_id = OLD.id
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_HAS_CHILDREN'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || OLD.code || ' tiene subcuentas.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.accounting_journal_lines
        WHERE tenant_id = OLD.tenant_id AND account_id = OLD.id
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_CANNOT_BE_DELETED'
      USING ERRCODE = 'P0001', DETAIL = 'La cuenta ' || OLD.code || ' tiene asientos: se desactiva, no se borra.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.accounting_operation_mappings
        WHERE tenant_id = OLD.tenant_id
          AND (debit_account_id = OLD.id OR credit_account_id = OLD.id)
     ) OR EXISTS (
       SELECT 1 FROM public.accounting_account_roles
        WHERE tenant_id = OLD.tenant_id AND account_id = OLD.id
     ) THEN
    RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_IN_USE'
      USING ERRCODE = 'P0001',
            DETAIL = 'La cuenta ' || OLD.code || ' figura en mapeos o roles: se desactiva, no se borra.';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS accounting_account_delete_guard_138 ON accounting_chart_of_accounts;
CREATE TRIGGER accounting_account_delete_guard_138
BEFORE DELETE ON accounting_chart_of_accounts
FOR EACH ROW EXECUTE FUNCTION accounting_account_delete_guard_138();

/*
 * Restricción de moneda: una línea, un rol o un mapeo en otra moneda no
 * entran en una cuenta restringida.
 */
CREATE OR REPLACE FUNCTION accounting_account_currency_guard_138() RETURNS trigger AS $$
DECLARE
  moneda char(3);
  cuentas uuid[];
  cuenta record;
BEGIN
  IF TG_TABLE_NAME = 'accounting_journal_lines' THEN
    SELECT currency INTO moneda FROM public.accounting_journal_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.entry_id;
    cuentas := ARRAY[NEW.account_id];
  ELSIF TG_TABLE_NAME = 'accounting_account_roles' THEN
    moneda := NEW.currency;
    cuentas := ARRAY[NEW.account_id];
  ELSE
    moneda := NEW.currency;
    cuentas := ARRAY[NEW.debit_account_id, NEW.credit_account_id];
  END IF;
  FOR cuenta IN
    SELECT code, currency_restriction FROM public.accounting_chart_of_accounts
     WHERE tenant_id = NEW.tenant_id AND id = ANY(cuentas)
       AND currency_restriction IS NOT NULL
  LOOP
    IF cuenta.currency_restriction <> moneda THEN
      RAISE EXCEPTION 'ACCOUNTING_ACCOUNT_CURRENCY_MISMATCH'
        USING ERRCODE = 'P0001',
              DETAIL = 'La cuenta ' || cuenta.code || ' solo admite ' || cuenta.currency_restriction || '.';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

DROP TRIGGER IF EXISTS accounting_line_currency_guard_138 ON accounting_journal_lines;
CREATE TRIGGER accounting_line_currency_guard_138
BEFORE INSERT ON accounting_journal_lines
FOR EACH ROW EXECUTE FUNCTION accounting_account_currency_guard_138();
DROP TRIGGER IF EXISTS accounting_role_currency_guard_138 ON accounting_account_roles;
CREATE TRIGGER accounting_role_currency_guard_138
BEFORE INSERT ON accounting_account_roles
FOR EACH ROW EXECUTE FUNCTION accounting_account_currency_guard_138();
DROP TRIGGER IF EXISTS accounting_mapping_currency_guard_138 ON accounting_operation_mappings;
CREATE TRIGGER accounting_mapping_currency_guard_138
BEFORE INSERT ON accounting_operation_mappings
FOR EACH ROW EXECUTE FUNCTION accounting_account_currency_guard_138();

-- ---------------------------------------------------------------------------
-- 4. Sembrar el catálogo desde la plantilla: una sola implementación.
-- ---------------------------------------------------------------------------
/*
 * Aplica la plantilla de la empresa (según `accounting_settings`) a su
 * catálogo. Determinista e idempotente: recorre la plantilla por nivel y
 * código; crea lo que falta, adopta lo que ya existe con la misma estructura
 * y no toca lo que la empresa personalizó. Termina colgando de la raíz de su
 * clase toda cuenta propia que todavía no tenga padre. Devuelve cuántas
 * cuentas creó.
 *
 * SECURITY INVOKER: la aplicación la llama con su RLS (solo ve y escribe su
 * empresa); la migración la llama como dueña, con FORCE suspendido.
 */
CREATE OR REPLACE FUNCTION accounting_apply_chart_template_138(p_tenant_id uuid, p_actor_id uuid)
RETURNS integer AS $$
DECLARE
  ajuste record;
  plantilla record;
  cuenta record;
  padre_id uuid;
  creadas integer := 0;
  con_historia boolean;
  conflicto_moneda boolean;
BEGIN
  SELECT * INTO ajuste FROM public.accounting_settings WHERE tenant_id = p_tenant_id;
  IF ajuste.tenant_id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF ajuste.template_edition IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_PROFILE_NOT_AVAILABLE'
      USING ERRCODE = 'P0001', DETAIL = 'El perfil ' || ajuste.accounting_profile || ' no tiene plantilla.';
  END IF;

  FOR plantilla IN
    SELECT * FROM public.accounting_chart_template_accounts
     WHERE profile = ajuste.accounting_profile AND edition = ajuste.template_edition
     ORDER BY level, code
  LOOP
    padre_id := NULL;
    IF plantilla.parent_code IS NOT NULL THEN
      SELECT id INTO padre_id FROM public.accounting_chart_of_accounts
       WHERE tenant_id = p_tenant_id AND code = plantilla.parent_code;
    END IF;

    SELECT * INTO cuenta FROM public.accounting_chart_of_accounts
     WHERE tenant_id = p_tenant_id AND code = plantilla.code;

    IF cuenta.id IS NULL THEN
      IF plantilla.parent_code IS NOT NULL AND padre_id IS NULL THEN
        RAISE EXCEPTION 'ACCOUNTING_TEMPLATE_PARENT_MISSING'
          USING ERRCODE = 'P0001',
                DETAIL = 'Falta la cuenta padre ' || plantilla.parent_code || ' de ' || plantilla.code || '.';
      END IF;
      INSERT INTO public.accounting_chart_of_accounts (
        tenant_id, code, name, account_type, normal_balance, description, created_by,
        allows_posting, controlled_by, parent_id, is_system, accounting_profile,
        currency_restriction
      ) VALUES (
        p_tenant_id, plantilla.code, plantilla.name, plantilla.account_type,
        plantilla.normal_balance, plantilla.description, p_actor_id,
        plantilla.allows_posting, plantilla.controlled_by, padre_id, true,
        ajuste.accounting_profile, plantilla.currency_restriction
      );
      creadas := creadas + 1;
      CONTINUE;
    END IF;

    IF cuenta.is_system THEN
      CONTINUE;
    END IF;

    IF cuenta.account_type <> plantilla.account_type
       OR cuenta.normal_balance <> plantilla.normal_balance
       OR cuenta.allows_posting <> plantilla.allows_posting THEN
      -- Una cuenta propia ocupa el código con otra estructura. Si la
      -- plantilla necesita ese código como grupo, sin él no hay árbol.
      IF NOT plantilla.allows_posting THEN
        RAISE EXCEPTION 'ACCOUNTING_TEMPLATE_CODE_CONFLICT'
          USING ERRCODE = 'P0001',
                DETAIL = 'La empresa ' || p_tenant_id || ' usa el código ' || plantilla.code
                         || ' para una cuenta posteable propia; la plantilla lo necesita como grupo.';
      END IF;
      RAISE NOTICE 'Empresa %: la cuenta % es propia y no coincide con la plantilla; se conserva.',
        p_tenant_id, plantilla.code;
      CONTINUE;
    END IF;

    -- Misma estructura: se adopta como cuenta del sistema.
    IF cuenta.parent_id IS NOT NULL AND cuenta.parent_id IS DISTINCT FROM padre_id AND EXISTS (
         SELECT 1 FROM public.accounting_chart_of_accounts
          WHERE tenant_id = p_tenant_id AND parent_id = cuenta.id
       ) THEN
      RAISE NOTICE 'Empresa %: la cuenta % tiene subcuentas propias; se conserva como propia.',
        p_tenant_id, plantilla.code;
      CONTINUE;
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.accounting_journal_lines
       WHERE tenant_id = p_tenant_id AND account_id = cuenta.id
    ) INTO con_historia;
    conflicto_moneda := plantilla.currency_restriction IS NOT NULL AND (
      EXISTS (
        SELECT 1 FROM public.accounting_journal_lines linea
          JOIN public.accounting_journal_entries asiento
            ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
         WHERE linea.tenant_id = p_tenant_id AND linea.account_id = cuenta.id
           AND asiento.currency <> plantilla.currency_restriction
      )
      OR EXISTS (
        SELECT 1 FROM public.accounting_operation_mappings
         WHERE tenant_id = p_tenant_id AND status = 'ACTIVE'
           AND (debit_account_id = cuenta.id OR credit_account_id = cuenta.id)
           AND currency <> plantilla.currency_restriction
      )
      OR EXISTS (
        SELECT 1 FROM public.accounting_account_roles
         WHERE tenant_id = p_tenant_id AND status = 'ACTIVE' AND account_id = cuenta.id
           AND currency <> plantilla.currency_restriction
      )
    );
    UPDATE public.accounting_chart_of_accounts
       SET parent_id = coalesce(padre_id, parent_id),
           is_system = true,
           accounting_profile = ajuste.accounting_profile,
           controlled_by = CASE
             WHEN controlled_by IS NULL AND NOT con_historia THEN plantilla.controlled_by
             ELSE controlled_by END,
           currency_restriction = CASE
             WHEN conflicto_moneda THEN NULL ELSE plantilla.currency_restriction END,
           name = CASE
             WHEN plantilla.legacy_name IS NOT NULL AND name = plantilla.legacy_name THEN plantilla.name
             ELSE name END,
           updated_at = CURRENT_TIMESTAMP
     WHERE tenant_id = p_tenant_id AND id = cuenta.id;
  END LOOP;

  -- Las cuentas propias sin padre (catálogo plano anterior) cuelgan de la
  -- raíz de su clase.
  UPDATE public.accounting_chart_of_accounts huerfana
     SET parent_id = raiz.id, updated_at = CURRENT_TIMESTAMP
    FROM public.accounting_chart_of_accounts raiz
   WHERE huerfana.tenant_id = p_tenant_id
     AND huerfana.parent_id IS NULL
     AND huerfana.code <> public.accounting_class_root_code_138(huerfana.account_type)
     AND raiz.tenant_id = p_tenant_id
     AND raiz.parent_id IS NULL
     AND raiz.code = public.accounting_class_root_code_138(huerfana.account_type);

  RETURN creadas;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

/*
 * Inicializa la contabilidad de una empresa: su configuración (si no existe)
 * y su catálogo desde la plantilla vigente del perfil. Idempotente: si ya
 * estaba inicializada, vuelve a aplicar la misma edición (crea lo que falte)
 * y no cambia la configuración.
 */
CREATE OR REPLACE FUNCTION accounting_initialize_138(
  p_tenant_id uuid,
  p_actor_id uuid,
  p_profile varchar,
  p_base_currency char(3),
  p_timezone varchar,
  p_fiscal_year_start_month smallint,
  p_framework varchar,
  p_framework_edition varchar
) RETURNS integer AS $$
DECLARE
  plantilla record;
  ajuste record;
BEGIN
  SELECT * INTO ajuste FROM public.accounting_settings WHERE tenant_id = p_tenant_id;
  IF ajuste.tenant_id IS NULL THEN
    SELECT * INTO plantilla FROM public.accounting_chart_templates
     WHERE profile = p_profile AND status = 'ACTIVE'
     ORDER BY edition DESC LIMIT 1;
    IF plantilla.profile IS NULL THEN
      RAISE EXCEPTION 'ACCOUNTING_PROFILE_NOT_AVAILABLE'
        USING ERRCODE = 'P0001', DETAIL = 'El perfil ' || p_profile || ' no tiene plantilla disponible.';
    END IF;
    INSERT INTO public.accounting_settings (
      tenant_id, accounting_profile, template_edition, base_currency,
      fiscal_year_start_month, accounting_framework, accounting_framework_edition,
      timezone, initialized_at, initialized_by, updated_by
    ) VALUES (
      p_tenant_id, plantilla.profile, plantilla.edition,
      coalesce(p_base_currency, plantilla.default_base_currency),
      coalesce(p_fiscal_year_start_month, 1),
      coalesce(p_framework, plantilla.default_framework),
      coalesce(p_framework_edition, plantilla.default_framework_edition),
      p_timezone, CURRENT_TIMESTAMP, p_actor_id, p_actor_id
    );
  ELSIF ajuste.initialized_at IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING_SETTINGS_LOCKED'
      USING ERRCODE = 'P0001', DETAIL = 'Configuración contable sin inicializar de origen desconocido.';
  END IF;
  RETURN public.accounting_apply_chart_template_138(p_tenant_id, p_actor_id);
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;

-- ---------------------------------------------------------------------------
-- 5. Empresas existentes: configuración y árbol desde la plantilla.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  empresa record;
  actor uuid;
  creadas integer;
BEGIN
  FOR empresa IN
    SELECT organizacion.id, organizacion.currency, organizacion.timezone
      FROM organizations organizacion
     WHERE EXISTS (
       SELECT 1 FROM accounting_chart_of_accounts cuenta
        WHERE cuenta.tenant_id = organizacion.id
     )
     ORDER BY organizacion.id
  LOOP
    SELECT created_by INTO actor FROM accounting_chart_of_accounts
     WHERE tenant_id = empresa.id ORDER BY created_at, id LIMIT 1;
    creadas := accounting_initialize_138(
      empresa.id, actor, 'RD_LENDING_SME', empresa.currency, empresa.timezone,
      1::smallint, NULL, NULL
    );
    RAISE NOTICE 'Empresa %: plan de cuentas RD_LENDING_SME aplicado (% cuentas nuevas).',
      empresa.id, creadas;
  END LOOP;
END $$;

-- Ya no queda ninguna cuenta fuera del árbol: el nivel es obligatorio y
-- coherente con el padre.
ALTER TABLE accounting_chart_of_accounts ALTER COLUMN level SET NOT NULL;
ALTER TABLE accounting_chart_of_accounts DROP CONSTRAINT IF EXISTS accounting_account_tree_shape_138;
ALTER TABLE accounting_chart_of_accounts
  ADD CONSTRAINT accounting_account_tree_shape_138 CHECK (
    (parent_id IS NULL AND level = 1 AND NOT allows_posting)
    OR (parent_id IS NOT NULL AND level BETWEEN 2 AND 10 AND parent_id <> id)
  );
CREATE UNIQUE INDEX IF NOT EXISTS accounting_account_one_root_per_class_138
  ON accounting_chart_of_accounts (tenant_id, account_type) WHERE parent_id IS NULL;

ALTER TABLE accounting_chart_of_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_journal_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_operation_mappings FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_account_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_settings FORCE ROW LEVEL SECURITY;

INSERT INTO schema_migrations(version, name)
VALUES (138, 'accounting_chart_profile') ON CONFLICT (version) DO NOTHING;
COMMIT;
