import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './dashboard.controller.js';

export const dashboardRouter = Router();

dashboardRouter.get('/dashboard', allowPermission('dashboard.view'), controller.getDashboard);
// Inicio por función operativa. Mismo permiso que el resumen: quien puede
// ver Inicio ve el suyo; lo que contiene lo decide su función y sus permisos.
dashboardRouter.get('/dashboard/home', allowPermission('dashboard.view'), controller.getHome);
// Contexto operativo para la barra superior: sin permiso propio, es de quien entra.
dashboardRouter.get('/dashboard/context', controller.getOperationalContext);
