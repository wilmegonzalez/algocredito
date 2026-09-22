import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './collections.controller.js';
import * as lateFeeWaiver from './late-fee-waiver.service.js';
import * as lateFeeWorkbench from './late-fee-workbench.service.js';

export const collectionsRouter = Router();

collectionsRouter.get('/collections/delinquency', allowPermission('collections.view'), controller.getDelinquencyPortfolio);
collectionsRouter.get('/collections/daily', allowPermission('collections.view'), controller.getDailyCollectionSummary);
collectionsRouter.get('/loans/:loanId/collections', allowPermission('collections.view'), controller.getLoanCollectionHistory);
collectionsRouter.post('/loans/:loanId/collections/actions', allowPermission('collections.create'), controller.postCollectionAction);
collectionsRouter.post('/loans/:loanId/collections/promises', allowPermission('collections.create'), controller.postPaymentPromise);
collectionsRouter.post('/loans/:loanId/collections/agreements', allowPermission('collections.create'), controller.postPaymentAgreement);
/*
 * Condonar mora tiene permiso propio y no lo cubre `collections.create`:
 * registrar una gestión de cobro y perdonar dinero no son la misma decisión.
 */
collectionsRouter.post(
  '/loans/:loanId/collections/late-fee-waivers',
  allowPermission('collections.late-fee.waive'),
  lateFeeWaiver.postLateFeeWaiver
);

/*
 * Condonación de mora en un solo sitio.
 *
 * Leer qué se puede condonar usa el permiso de consulta de cobranza; perdonar
 * sigue exigiendo `collections.late-fee.waive`, que es un permiso propio:
 * mirar la mora y perdonarla no son la misma decisión.
 */
collectionsRouter.get(
  '/collections/late-fees',
  allowPermission('collections.view'),
  lateFeeWorkbench.getLateFeeWorkbench
);
collectionsRouter.get(
  '/collections/late-fee-waivers',
  allowPermission('collections.view'),
  lateFeeWorkbench.getLateFeeWaivers
);
