import {platformMailAvailable} from '../../shared/platform-mail.js';
import type { RequestHandler } from 'express';
import { platformRepository as repository } from './platform.repository.js';
import { config } from '../../core/config/environment.js';
import { APPLICATION_VERSION } from '../../core/config/runtime-info.js';
import { AlgoBackCatalogService } from '../subscriptions/algoback/algoback-catalog.service.js';
import type { CatalogProjection } from '../subscriptions/algoback/algoback-catalog.types.js';
import { isCustomerSelectablePlan } from '../subscriptions/plan-catalog.contract.js';

/*
 * Catálogo de venta tal como lo publica AlgoBack. Es solo lo que se ofrece:
 * `includedModules` no concede nada a nadie; los módulos de una empresa salen
 * de su entitlement confirmado.
 */
export function catalogPlansResponse(catalog: CatalogProjection) {
  return catalog.plans.filter(plan => isCustomerSelectablePlan(plan.externalPlanCode)).map((plan) => ({
    id: plan.localPlanId,
    code: plan.localPlanCode,
    externalPlanCode: plan.externalPlanCode,
    name: plan.name,
    currency: plan.currency,
    priceMonthly: plan.priceMonthly,
    priceYearly: plan.priceYearly,
    maxUsers: plan.maxUsers,
    maxActiveLoans: plan.maxActiveLoans,
    maxClients: plan.maxClients,
    maxBranches: plan.maxBranches,
    maxLoanProducts: plan.maxLoanProducts,
    includedModules: plan.enabledModules,
    features: plan.includedFeatures
  }));
}

export const getPlans: RequestHandler = async (req, res, next) => {
  try {
    if (!config.DEPLOYMENT.subscriptionsEnabled) {
      res.status(404).json({
        code: 'SAAS_FEATURE_DISABLED',
        message: 'Los planes SaaS no están disponibles en modo local.'
      });
      return;
    }
    if (config.SUBSCRIPTION_BILLING_AUTHORITY === 'ALGOBACK') {
      const catalog = await new AlgoBackCatalogService().get({
        correlationId: String(res.locals.requestId ?? '') || undefined
      });
      res.json(catalogPlansResponse(catalog));
      return;
    }
    /*
     * Solo los planes que se pueden contratar. La prueba gratuita existe en la
     * tabla porque ahí viven sus cupos, pero ofrecerla como una tarjeta más
     * invitaría a contratar algo que ya se tiene y que cuesta cero.
     */
    const result = await repository.query(
      `SELECT id, code, name, currency,
              price_monthly::float AS "priceMonthly",
              price_yearly::float AS "priceYearly",
              max_users AS "maxUsers", max_active_loans AS "maxActiveLoans",
              max_clients AS "maxClients",
              max_branches AS "maxBranches",
              max_loan_products AS "maxLoanProducts",
              included_modules AS "includedModules", features
       FROM plans WHERE is_active = true AND is_listed = true
        ORDER BY price_monthly`
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
};

/**
 * «Reintentar» de la pantalla de Suscripción: vuelve a pedir el catálogo a
 * AlgoBack aunque el de la caché siga vigente. Va detrás de la sesión y del
 * permiso subscription.view (no es la ruta pública /plans), la URL de
 * AlgoBack es la configurada y el lease del catálogo coalesce las pulsaciones
 * simultáneas en una sola llamada. Si AlgoBack no responde se sirve el último
 * catálogo confirmado, igual que en /plans.
 */
export const refreshPlans: RequestHandler = async (_req, res, next) => {
  try {
    if (!config.DEPLOYMENT.subscriptionsEnabled || config.SUBSCRIPTION_BILLING_AUTHORITY !== 'ALGOBACK') {
      res.status(404).json({
        code: 'ALGOBACK_CATALOG_NOT_APPLICABLE',
        message: 'El catálogo de planes no se sincroniza con AlgoBack en esta instalación.'
      });
      return;
    }
    const catalog = await new AlgoBackCatalogService().get({
      forceRefresh: true,
      correlationId: String(res.locals.requestId ?? '') || undefined
    });
    res.json(catalogPlansResponse(catalog));
  } catch (error) {
    next(error);
  }
};

/**
 * Lo que la pantalla «Acerca de» necesita saber.
 *
 * Se sirve desde aquí porque es el mismo sitio de donde ya sale el nombre de la
 * aplicación: un solo origen para lo que identifica a la instalación, y una
 * sola petición al arrancar.
 *
 * Lo que NO va aquí es tan importante como lo que va. Este endpoint es público
 * —se consulta antes de iniciar sesión— así que no puede llevar nombres de
 * servidor, direcciones internas, cadenas de conexión ni nada del entorno más
 * allá de si es producción o no. La versión y el identificador de compilación
 * sí: son lo que se le pide a alguien cuando reporta un problema.
 */
function aboutSection() {
  /*
   * Los campos vacíos se omiten en vez de viajar como cadena vacía: la pantalla
   * decide qué enseñar por presencia, y un enlace vacío se pintaría como un
   * enlace roto.
   */
  const soporte = {
    helpCenterUrl: config.SUPPORT_HELP_URL,
    contactEmail: config.SUPPORT_EMAIL,
    issueUrl: config.SUPPORT_ISSUE_URL
  };
  const legal = {
    privacyUrl: config.LEGAL_PRIVACY_URL,
    termsUrl: config.LEGAL_TERMS_URL,
    cookiesUrl: config.LEGAL_COOKIES_URL,
    thirdPartyLicensesUrl: config.LEGAL_LICENSES_URL
  };
  return {
    vendor: { name: config.VENDOR_NAME, url: config.VENDOR_URL },
    support: soporte,
    legal,
    runtime: {
      apiVersion: APPLICATION_VERSION,
      /*
       * El identificador de la compilación que está sirviendo. En una
       * instalación real es el nombre del release activo; en desarrollo, la
       * versión del paquete. No es un dato de infraestructura: es lo que
       * permite saber si dos personas están mirando lo mismo.
       */
      build: APPLICATION_VERSION,
      environment: config.NODE_ENV
    }
  };
}

export const getDeploymentConfig: RequestHandler = async (_req, res, next) => {
  try {
    let initialSetupRequired = false;
    if (config.DEPLOYMENT.deploymentMode === 'ON_PREMISES') {
      const result = await repository.withTenant(
        config.DEPLOYMENT.singleTenantId!,
        (client) => client.query(
          `SELECT EXISTS (
             SELECT 1
             FROM memberships m
             JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
             JOIN users u ON u.id = m.user_id
             WHERE m.tenant_id = $1
               AND m.is_active = true
               AND u.is_active = true
               AND r.is_owner = true
           ) AS "ownerExists"`,
          [config.DEPLOYMENT.singleTenantId]
        )
      );
      initialSetupRequired = !result.rows[0]?.ownerExists;
    }
    res.json({
      /*
       * El nombre de la aplicación viaja aquí porque el frontend es estático:
       * se compila una vez y no lee variables de entorno en el navegador. Es
       * el primer endpoint que consulta al arrancar, así que la interfaz puede
       * pintarse ya con el nombre correcto.
       */
      appName: config.APP_DISPLAY_NAME,
      deploymentMode: config.DEPLOYMENT.deploymentMode,
      tenancyMode: config.DEPLOYMENT.tenancyMode,
      publicRegistrationEnabled: config.DEPLOYMENT.publicRegistrationEnabled,
      organizationSelectionEnabled: config.DEPLOYMENT.organizationSelectionEnabled,
      subscriptionsEnabled: config.DEPLOYMENT.subscriptionsEnabled,
      initialSetupRequired,
      passwordRecoveryEnabled: platformMailAvailable(),
      about: aboutSection()
    });
  } catch (error) {
    next(error);
  }
};
