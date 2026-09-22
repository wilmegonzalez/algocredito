import { Router } from 'express';
import * as controller from './platform.controller.js';

export const platformRouter = Router();

platformRouter.get('/plans', controller.getPlans);
platformRouter.get('/platform/config', controller.getDeploymentConfig);
