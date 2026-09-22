import type { RequestHandler } from 'express';
import * as service from './subscription-webhooks.service.js';

export const appleSubscriptionWebhook: RequestHandler = (req, res, next) =>
  service.appleSubscriptionWebhook(req, res, next);

export const googleSubscriptionWebhook: RequestHandler = (req, res, next) =>
  service.googleSubscriptionWebhook(req, res, next);
