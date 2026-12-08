import { Router } from 'express';
import { clientLookupLimiter, postClientLookup } from './client-lookup.service.js';
import * as controller from './search.controller.js';

export const searchRouter = Router();

searchRouter.get('/search', controller.getGlobalSearch);

searchRouter.post('/search/clients', clientLookupLimiter, postClientLookup);
