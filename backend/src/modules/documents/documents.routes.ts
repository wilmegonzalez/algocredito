import express, { Router } from 'express';
import { config } from '../../core/config/environment.js';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './documents.controller.js';

export const documentsRouter = Router();

documentsRouter.get(
  '/clients/:clientId/documents',
  allowPermission('clients.documents.view'),
  controller.getClientDocuments
);
documentsRouter.put(
  '/clients/:clientId/documents/:side',
  allowPermission('clients.documents.upload'),
  express.raw({
    type: ['application/pdf', 'image/jpeg', 'image/png'],
    limit: config.MAX_UPLOAD_BYTES
  }),
  controller.putClientDocument
);
documentsRouter.get(
  '/client-documents/:documentId/content',
  allowPermission('clients.documents.view'),
  controller.getClientDocumentContent
);
