import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './onboarding.controller.js';
export const onboardingRouter = Router();
onboardingRouter.get('/onboarding', allowPermission('organization.manage'), controller.getOnboarding);
onboardingRouter.post('/onboarding', allowPermission('organization.manage'), controller.postOnboarding);
