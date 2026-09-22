import type { RequestHandler } from 'express';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { productsRepository as repository } from './products.repository.js';
import { evaluatePlanResource } from '../subscriptions/plan-limits.repository.js';
import { resourceLimitError } from '../subscriptions/plan-limits.service.js';
import {
  productDeactivationSchema,
  productSchema,
  productUpdateSchema
} from './products.schemas.js';

const fields = `
  id, name, description,
  minimum_amount::float AS "minimumAmount",
  maximum_amount::float AS "maximumAmount",
  annual_interest_rate::float AS "annualInterestRate",
  minimum_interest_rate::float AS "minimumInterestRate",
  maximum_interest_rate::float AS "maximumInterestRate",
  calculation_method AS "calculationMethod",
  minimum_installments AS "minimumInstallments",
  maximum_installments AS "maximumInstallments",
  allowed_frequencies AS "allowedFrequencies",
  grace_period_days AS "gracePeriodDays",
  late_fee_percent::float AS "lateFeePercent",
  COALESCE(late_fee_mode, 'FLAT') AS "lateFeeMode",
  fixed_penalty::float AS "fixedPenalty",
  charges, required_guarantees AS "requiredGuarantees",
  required_documents AS "requiredDocuments",
  approval_rules AS "approvalRules",
  is_active AS "isActive", version,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

export const getProducts: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const includeInactive = req.query.includeInactive === 'true';
    const result = await repository.withTenant(auth.tenantId, async (client) =>
      client.query(
        `SELECT ${fields}
         FROM loan_products
         WHERE tenant_id = $1
           AND ($2::boolean = true OR is_active = true)
         ORDER BY is_active DESC, lower(name)`,
        [auth.tenantId, includeInactive]
      )
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
};

export const postProduct: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = productSchema.parse(req.body);
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      /*
       * El cupo se comprueba dentro de la transacción que va a crear el
       * producto, no antes: comprobarlo fuera dejaría el hueco entre la
       * comprobación y el alta por el que se cuela un producto de más.
       */
      const cupo = await evaluatePlanResource(client, auth.tenantId, 'LOAN_PRODUCTS');
      if (!cupo.allowed) throw resourceLimitError('LOAN_PRODUCTS', cupo, cupo.upgradeTo);
      const result = await client.query(
        `INSERT INTO loan_products (
           tenant_id, name, description, minimum_amount, maximum_amount,
           annual_interest_rate, calculation_method, minimum_installments,
           maximum_installments, allowed_frequencies, grace_period_days,
           late_fee_percent, fixed_penalty, charges, required_guarantees,
           required_documents, approval_rules, is_active, created_by, updated_by,
           minimum_interest_rate, maximum_interest_rate, late_fee_mode
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10::text[],$11,$12,$13,
           $14::jsonb,$15::jsonb,$16::jsonb,$17::jsonb,$18,$19,$19,$20,$21,$22
         )
         RETURNING ${fields}`,
        [
          auth.tenantId, data.name, data.description, data.minimumAmount,
          data.maximumAmount, data.annualInterestRate, data.calculationMethod,
          data.minimumInstallments, data.maximumInstallments,
          data.allowedFrequencies, data.gracePeriodDays, data.lateFeePercent,
          data.fixedPenalty, JSON.stringify(data.charges),
          JSON.stringify(data.requiredGuarantees),
          JSON.stringify(data.requiredDocuments),
          JSON.stringify(data.approvalRules), data.isActive, auth.userId,
          data.minimumInterestRate, data.maximumInterestRate, data.lateFeeMode
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_PRODUCT_CREATED', 'loan_product', result.rows[0].id,
        { product: result.rows[0] }
      );
      return result.rows[0];
    });
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
};

export const patchProduct: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const productId = uuid.parse(req.params.id);
    const patch = productUpdateSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const currentResult = await client.query(
        `SELECT ${fields} FROM loan_products
         WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [auth.tenantId, productId]
      );
      if (!currentResult.rowCount) return null;
      const current = currentResult.rows[0];
      const merged = productSchema.parse({
        name: current.name,
        description: current.description,
        minimumAmount: current.minimumAmount,
        maximumAmount: current.maximumAmount,
        annualInterestRate: current.annualInterestRate,
        minimumInterestRate: current.minimumInterestRate,
        maximumInterestRate: current.maximumInterestRate,
        calculationMethod: current.calculationMethod,
        minimumInstallments: current.minimumInstallments,
        maximumInstallments: current.maximumInstallments,
        allowedFrequencies: current.allowedFrequencies,
        gracePeriodDays: current.gracePeriodDays,
        lateFeePercent: current.lateFeePercent,
        lateFeeMode: current.lateFeeMode,
        fixedPenalty: current.fixedPenalty,
        charges: current.charges,
        requiredGuarantees: current.requiredGuarantees,
        requiredDocuments: current.requiredDocuments,
        approvalRules: current.approvalRules,
        isActive: current.isActive,
        ...Object.fromEntries(
          Object.entries(patch).filter(([key, value]) =>
            key !== 'reason' && value !== undefined
          )
        )
      });
      /*
       * Reactivar cuenta como crear.
       *
       * El cupo mira los productos activos, así que sin esto bastaría con
       * desactivar uno, crear otro y volver a activar el primero para tener
       * uno de más. Solo se comprueba cuando el cambio es de inactivo a
       * activo: guardar un producto ya activo no consume cupo nuevo.
       */
      if (merged.isActive && !current.isActive) {
        const cupo = await evaluatePlanResource(client, auth.tenantId, 'LOAN_PRODUCTS');
        if (!cupo.allowed) {
          throw resourceLimitError('LOAN_PRODUCTS', cupo, cupo.upgradeTo);
        }
      }
      const result = await client.query(
        `UPDATE loan_products SET
           name=$3, description=$4, minimum_amount=$5, maximum_amount=$6,
           annual_interest_rate=$7, calculation_method=$8,
           minimum_installments=$9, maximum_installments=$10,
           allowed_frequencies=$11::text[], grace_period_days=$12,
           late_fee_percent=$13, fixed_penalty=$14, charges=$15::jsonb,
           required_guarantees=$16::jsonb, required_documents=$17::jsonb,
           approval_rules=$18::jsonb, is_active=$19,
           minimum_interest_rate=$21, maximum_interest_rate=$22,
           late_fee_mode=$23,
           version=version+1, updated_by=$20,
           deactivated_at=CASE WHEN $19 THEN NULL ELSE CURRENT_TIMESTAMP END,
           updated_at=CURRENT_TIMESTAMP
         WHERE tenant_id=$1 AND id=$2
         RETURNING ${fields}`,
        [
          auth.tenantId, productId, merged.name, merged.description,
          merged.minimumAmount, merged.maximumAmount, merged.annualInterestRate,
          merged.calculationMethod, merged.minimumInstallments,
          merged.maximumInstallments, merged.allowedFrequencies,
          merged.gracePeriodDays, merged.lateFeePercent, merged.fixedPenalty,
          JSON.stringify(merged.charges), JSON.stringify(merged.requiredGuarantees),
          JSON.stringify(merged.requiredDocuments),
          JSON.stringify(merged.approvalRules), merged.isActive, auth.userId,
          merged.minimumInterestRate, merged.maximumInterestRate,
          merged.lateFeeMode
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_PRODUCT_UPDATED', 'loan_product', productId,
        { reason: patch.reason, previous: current, next: result.rows[0] }
      );
      return result.rows[0];
    });
    if (!updated) {
      res.status(404).json({ message: 'Producto no encontrado.' });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

export const postProductDeactivation: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const productId = uuid.parse(req.params.id);
    const { reason } = productDeactivationSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT id, name, is_active AS "isActive"
         FROM loan_products
         WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
        [auth.tenantId, productId]
      );
      if (!current.rowCount) return null;
      if (!current.rows[0].isActive) return current.rows[0];
      await client.query(
        `UPDATE loan_products
         SET is_active=false, deactivated_at=CURRENT_TIMESTAMP,
             updated_at=CURRENT_TIMESTAMP, updated_by=$3, version=version+1
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, productId, auth.userId]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_PRODUCT_DEACTIVATED', 'loan_product', productId,
        { reason, previous: current.rows[0], newStatus: 'INACTIVE' }
      );
      return { id: productId, isActive: false };
    });
    if (!result) {
      res.status(404).json({ message: 'Producto no encontrado.' });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};
