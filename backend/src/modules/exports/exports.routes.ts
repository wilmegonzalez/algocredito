import { Router } from 'express';
import * as controller from './exports.controller.js';

export const exportsRouter = Router();

// El catálogo no lleva permiso propio: solo enumera lo que este usuario ya
// puede exportar, así que quien no puede nada recibe una lista vacía.
exportsRouter.get('/exports', controller.getCatalog);
// El permiso de cada conjunto se comprueba dentro, contra el catálogo.
exportsRouter.get('/exports/:code', controller.getExport);
