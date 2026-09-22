import { Router } from 'express';
import * as controller from './subscription-webhooks.controller.js';

export const subscriptionWebhooksRouter = Router();

subscriptionWebhooksRouter.post('/apple', controller.appleSubscriptionWebhook);
subscriptionWebhooksRouter.post('/google', controller.googleSubscriptionWebhook);
